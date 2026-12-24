"""Android USB location testing through the AOSP LocationManager shell interface."""

import logging
import os
import re
import shutil
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path


class AndroidError(Exception):
    pass


def find_adb(project):
    bundled = project / ".runtime" / "android" / "platform-tools" / "adb.exe"
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    candidates = [bundled, Path(sdk) / "platform-tools" / "adb.exe" if sdk else None]
    local = os.environ.get("LOCALAPPDATA")
    if local:
        candidates.append(Path(local) / "Android" / "Sdk" / "platform-tools" / "adb.exe")
    return next((str(path) for path in candidates if path and path.is_file()), None) or shutil.which("adb")


def adb_call(adb, *arguments):
    try:
        result = subprocess.run(
            [adb, *arguments], stdin=subprocess.DEVNULL, capture_output=True,
            encoding="utf-8", errors="replace", creationflags=subprocess.CREATE_NO_WINDOW, timeout=6,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise AndroidError("无法运行 ADB 或读取安卓设备。请检查 USB 数据线后重试。") from exc
    return result


@dataclass(frozen=True)
class AndroidPhone:
    adb: str
    serial: str
    transport: str
    version: str
    model: str
    platform = "android"

    @property
    def label(self):
        return f"Android {self.version} · {self.model}"

    def shell(self, *arguments):
        result = adb_call(self.adb, "-t", self.transport, "shell", *arguments)
        error = result.stderr.strip()
        output = result.stdout.strip()
        # Android ShellCommand may print valid help with exit status -1 (255).
        if arguments == ("cmd", "location", "help") and output.startswith("Location service commands:") and not error:
            return output
        if result.returncode or error or output.startswith(("Error:", "Exception", "Unknown command")):
            logging.warning("Android shell command failed: %s", (error or output)[-500:])
            raise AndroidError("安卓设备未接受测试定位命令。请检查 USB 授权和系统定位设置。")
        return output


def find_android(adb):
    if not adb:
        return None
    # ADB's USB selector ignores emulators and network debugging transports.
    result = adb_call(adb, "-d", "get-serialno")
    if result.returncode:
        error = result.stderr.lower()
        if "unauthorized" in error:
            raise AndroidError("检测到安卓手机。请解锁并允许这台电脑进行 USB 调试。")
        if "offline" in error:
            raise AndroidError("安卓 USB 调试连接离线。请重新插线后刷新。")
        if "more than one" in error or "multiple" in error:
            raise AndroidError("检测到多台安卓 USB 设备。请只连接要测试的手机。")
        if "no devices" in error or "no usb" in error or "not found" in error:
            return None
        raise AndroidError("ADB 无法读取 USB 设备。请刷新连接重试。")
    serial = result.stdout.strip()
    listing = adb_call(adb, "devices", "-l")
    for row in listing.stdout.splitlines():
        columns = row.split()
        if not columns or columns[0] != serial or len(columns) < 2:
            continue
        if columns[1] != "device":
            raise AndroidError("检测到安卓手机。请解锁并允许 USB 调试。")
        match = re.search(r"\btransport_id:([0-9]+)$", row)
        if not match:
            break
        model = next((value[6:].replace("_", " ") for value in columns if value.startswith("model:")), "USB 设备")
        phone = AndroidPhone(adb, serial, match[1], "", model)
        version = phone.shell("getprop", "ro.build.version.release")
        return AndroidPhone(adb, serial, phone.transport, version or "版本未知", model)
    raise AndroidError("安卓 USB 设备刚刚断开，请重新连接后刷新。")


class AndroidLocation:
    """Own one test provider and return the shell's mock AppOp to its prior mode."""

    providers = {
        "gps": ("--requiresSatellite",),
        "network": ("--requiresNetwork", "--requiresCell"),
        "fused": (),
    }

    def __init__(self, phone):
        self.phone = phone
        self.point = None
        self._mode_to_restore = None
        self._installed = []
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread = None
        self._error = None

    @property
    def active(self):
        return self.point is not None and self._error is None and not self._stop.is_set()

    def _provider(self, command, provider, *args):
        return self.phone.shell("cmd", "location", "providers", command, provider, *args)

    def _prepare(self):
        if self.phone.shell("cmd", "location", "is-location-enabled") != "true":
            raise AndroidError("请在安卓手机上开启系统位置信息后重试。此系统也可能缺少 AOSP 定位测试命令。")
        help_text = self.phone.shell("cmd", "location", "help")
        if "set-test-provider-location" not in help_text:
            raise AndroidError("这台安卓手机的系统未提供 AOSP 测试定位命令。")
        mode_text = self.phone.shell("cmd", "appops", "get", "com.android.shell", "android:mock_location")
        match = re.search(r"(?:MOCK_LOCATION|Default mode):\s*(allow|ignore|deny|default|foreground)\b", mode_text)
        if not match and "No operations" not in mode_text:
            raise AndroidError("无法读取安卓模拟定位授权状态，请检查系统兼容性。")
        mode = match[1] if match else "default"
        if mode != "allow":
            self._mode_to_restore = mode
            self.phone.shell("cmd", "appops", "set", "com.android.shell", "android:mock_location", "allow")
        for provider, properties in self.providers.items():
            self._provider("add-test-provider", provider, *properties)
            self._installed.append(provider)
            self._provider("set-test-provider-enabled", provider, "true")

    def _write(self, lat, lon):
        for provider in self._installed:
            self._provider("set-test-provider-location", provider, "--location", f"{lat},{lon}", "--accuracy", "5")

    def set(self, lat, lon):
        with self._lock:
            if self._stop.is_set():
                raise AndroidError("安卓定位会话已停止，请重新连接。")
            if self._error:
                raise AndroidError(self._error)
            if not self._installed:
                self._prepare()
            self._write(lat, lon)
            self.point = {"lat": lat, "lon": lon}
            if self._thread is None:
                self._thread = threading.Thread(target=self._refresh, name="android-location-refresh", daemon=True)
                self._thread.start()

    def _refresh(self):
        # Keep single-point fixes fresh. The lock prevents an old refresh overwriting a newer route point.
        while not self._stop.wait(1):
            with self._lock:
                if self._stop.is_set():
                    break
                try:
                    self._write(self.point["lat"], self.point["lon"])
                except AndroidError as exc:
                    self._error = str(exc)
                    logging.warning("Android location refresh stopped: %s", exc)
                    return

    def stop(self, phone=None):
        self._stop.set()
        with self._lock:
            if phone:
                if phone.serial != self.phone.serial:
                    raise AndroidError("请连接原来的安卓手机，再恢复真实定位。")
                self.phone = phone
            errors = []
            for provider in self._installed.copy():
                try:
                    self._provider("remove-test-provider", provider)
                    self._installed.remove(provider)
                except AndroidError as exc:
                    errors.append(exc)
            if not self._installed and self._mode_to_restore is not None:
                self.phone.shell("cmd", "appops", "set", "com.android.shell", "android:mock_location", self._mode_to_restore)
                self._mode_to_restore = None
            if errors:
                raise errors[0]
            self.point = None
