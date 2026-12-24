import asyncio
import hashlib
import json
import logging
import math
import msvcrt
import re
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from contextlib import AsyncExitStack
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

from android_location import AndroidError, AndroidLocation, AndroidPhone, find_adb, find_android
from route_presets import DEFAULT_VENUE_ID, PresetError, RoutePresets


PROJECT = Path(__file__).resolve().parent.parent
DATA = PROJECT / ".runtime" / "location-ui"
WEB = Path(__file__).resolve().parent / "web"
CLI = [str(Path(sys.executable).with_name("python.exe")), "-m", "pymobiledevice3"]
COORDINATE = re.compile(r"-?[0-9]{1,3}(?:\.[0-9]{1,7})?\Z", re.ASCII)
QUANTUM = Decimal("0.0000001")
SET_READY = b"Press ENTER to exit>"
VENUE_IDS = (DEFAULT_VENUE_ID, "zju-zjg-west", "zju-zjg-east")


class UserError(Exception):
    pass


def coordinate(value, limit):
    if not isinstance(value, str) or not COORDINATE.fullmatch(value):
        raise UserError("坐标格式无效，请重新在地图上选点。")
    number = Decimal(value)
    if abs(number) > limit:
        raise UserError("坐标超出地图范围，请重新选点。")
    return format((number or Decimal(0)).quantize(QUANTUM), "f")


def route_parameters(points, interval):
    if type(interval) not in (float, int) or not 0 < interval < math.inf:
        raise UserError("切换间隔请输入大于 0 的秒数。")
    if not isinstance(points, list) or not points or any(not isinstance(point, dict) for point in points):
        raise UserError("请先在地图上添加顺序点。")
    timed = any("time" in point for point in points)
    measured = any("distanceMeters" in point for point in points)
    previous_distance = None
    normalized = []
    previous = None
    for point in points:
        entry = {"lat": coordinate(point.get("lat"), Decimal("85.0511288")),
                 "lon": coordinate(point.get("lon"), Decimal(180))}
        if "breakBefore" in point:
            if type(point["breakBefore"]) is not bool:
                raise UserError("路线断点标记无效，请重新生成轨迹。")
            if point["breakBefore"]:
                entry["breakBefore"] = True
        if timed:
            seconds = point.get("time")
            if type(seconds) not in (float, int) or not 0 <= seconds < math.inf:
                raise UserError("路线采样时间无效，请重新生成轨迹。")
            if (previous is None and seconds != 0) or (previous is not None and seconds <= previous):
                raise UserError("路线采样时间必须从 0 开始依次递增。")
            entry["time"] = float(seconds)
            previous = seconds
        if measured:
            distance = point.get("distanceMeters")
            if type(distance) not in (float, int) or not 0 <= distance < math.inf:
                raise UserError("路线累计路程无效，请重新生成轨迹。")
            if (previous_distance is None and distance != 0) or (previous_distance is not None and distance < previous_distance):
                raise UserError("路线累计路程必须从 0 开始且不能递减。")
            entry["distanceMeters"] = float(distance)
            previous_distance = distance
        normalized.append(entry)
    return normalized, float(interval)


@dataclass
class RouteJob:
    points: list
    interval: float
    target: "Phone | AndroidPhone"
    venue_id: str = VENUE_IDS[0]
    id: str = field(default_factory=lambda: uuid4().hex)
    cancel: threading.Event = field(default_factory=threading.Event)
    sent: int = 0
    phase: str = "running"
    message: str = "正在发送第一个点…"

    def snapshot(self):
        return {"id": self.id, "venueId": self.venue_id, "total": len(self.points),
                "sent": self.sent, "phase": self.phase, "message": self.message}


@dataclass(frozen=True)
class Phone:
    serial: str
    version: str
    platform = "ios"

    @property
    def label(self):
        return f"iPhone · iOS {self.version}"

    @property
    def version_parts(self):
        return tuple(int(value) for value in self.version.split(".")[:2])

    @property
    def location_command(self):
        if self.version_parts >= (17,):
            return ["developer", "dvt", "simulate-location"]
        return ["developer", "simulate-location"]


class PhoneNotFound(UserError):
    pass


class AppleServiceUnavailable(UserError):
    pass


async def find_phone():
    from pymobiledevice3.exceptions import ConnectionFailedToUsbmuxdError
    from pymobiledevice3.lockdown import create_using_usbmux
    from pymobiledevice3.usbmux import list_devices

    try:
        devices = await asyncio.wait_for(list_devices(), 6)
    except (TimeoutError, ConnectionFailedToUsbmuxdError) as exc:
        raise AppleServiceUnavailable("如连接的是 iPhone，请打开 Windows 的「Apple 设备」应用，再刷新连接。") from exc
    usb = [device for device in devices if device.connection_type == "USB"]
    if not usb:
        raise PhoneNotFound("请连接手机、解锁后刷新。安卓手机需要开启 USB 调试。")
    if len(usb) > 1:
        raise UserError("检测到多台 USB 设备。请只保留要设置的 iPhone。")

    try:
        client = await asyncio.wait_for(
            create_using_usbmux(serial=usb[0].serial, autopair=False), 8
        )
    except Exception as exc:
        logging.warning("Unable to query USB device: %s", type(exc).__name__)
        raise UserError("请解锁 iPhone，并在手机上确认信任这台电脑。") from exc
    try:
        if not client.paired:
            raise UserError("请解锁 iPhone，并在手机上确认信任这台电脑。")
        if not client.product_version:
            raise UserError("无法读取 iOS 版本，请重新连接 iPhone。")
        name = await client.get_value(key="ProductType")
        if not isinstance(name, str) or not name.startswith("iPhone"):
            raise UserError("请连接需要设置的 iPhone。")
        return Phone(usb[0].serial, client.product_version)
    finally:
        await client.close()


def run_cli(arguments, timeout, label):
    try:
        result = subprocess.run(
            CLI + arguments,
            capture_output=True,
            stdin=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise UserError(f"{label}超时。请保持手机解锁、USB 连接后重试。") from exc
    if result.returncode != 0:
        logging.warning("%s failed: %s", label, result.stderr.decode("utf-8", "replace")[-1200:])
        raise UserError(f"{label}失败。请确认手机已解锁并保持 USB 连接。")
    return result.stdout.decode("utf-8", "replace").strip()


class RunningLocation:
    def __init__(self, phone, lat, lon):
        self.phone = phone
        self.point = {"lat": lat, "lon": lon}
        self.data = bytearray()
        self.changed = threading.Event()
        self.process = subprocess.Popen(
            CLI + phone.location_command + ["set", "--udid", phone.serial, "--", lat, lon],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        try:
            with self.process.stdout as stream:
                while chunk := stream.read1(4096):
                    self.data.extend(chunk)
                    self.changed.set()
        finally:
            self.changed.set()

    @property
    def active(self):
        return self.process.poll() is None or self.phone.version_parts < (17,)

    def ready(self):
        if self.phone.version_parts < (17,):
            try:
                return self.process.wait(timeout=25) == 0
            except subprocess.TimeoutExpired:
                return False
        until = time.monotonic() + 25
        while time.monotonic() < until:
            if SET_READY in self.data:
                return self.process.poll() is None
            if self.process.poll() is not None:
                return False
            self.changed.wait(0.2)
            self.changed.clear()
        return False

    def stop(self):
        try:
            if self.process.poll() is None:
                try:
                    self.process.stdin.write(b"\n")
                    self.process.stdin.flush()
                    self.process.wait(timeout=3)
                except (BrokenPipeError, subprocess.TimeoutExpired):
                    if self.process.poll() is None:
                        self.process.terminate()
                        self.process.wait(timeout=3)
        finally:
            self.process.stdin.close()
            self.reader.join(timeout=1)


class ReusableLocation:
    """Own a USB DVT connection while the app is sending locations to one iPhone."""

    def __init__(self, phone):
        self.phone = phone
        self.point = None
        self._resources = None
        self._location = None
        self._disconnected = threading.Event()
        self._loop = asyncio.SelectorEventLoop()
        self._thread = threading.Thread(target=self._run, daemon=True, name="location-dvt")
        self._thread.start()

    @property
    def active(self):
        return self.point is not None and not self._disconnected.is_set()

    def _run(self):
        try:
            self._loop.run_forever()
        finally:
            pending = asyncio.all_tasks(self._loop)
            for task in pending:
                task.cancel()
            if pending:
                self._loop.run_until_complete(asyncio.wait(pending, timeout=2))
            self._loop.close()

    def _call(self, operation, timeout):
        future = asyncio.run_coroutine_threadsafe(asyncio.wait_for(operation, timeout), self._loop)
        try:
            return future.result(timeout=timeout + 2)
        except TimeoutError:
            future.cancel()
            raise

    async def _watch(self, connection):
        await connection.wait_disconnected()
        self._disconnected.set()

    async def _open(self):
        from pymobiledevice3.remote.userspace_tunnel import UserspaceRsdTunnel
        from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
        from pymobiledevice3.services.dvt.instruments.location_simulation import LocationSimulation

        async with AsyncExitStack() as resources:
            rsd = await resources.enter_async_context(
                UserspaceRsdTunnel(serial=self.phone.serial, autopair=False, remotepairing_fallback=False)
            )
            dvt = await resources.enter_async_context(DvtProvider(rsd))
            self._location = await resources.enter_async_context(LocationSimulation(dvt))
            self._resources = resources.pop_all()
            asyncio.create_task(self._watch(dvt.dtx), name="location-disconnect")

    async def _set(self, lat, lon):
        if self._resources is None:
            await self._open()
        await self._location.set(float(lat), float(lon))

    def set(self, lat, lon):
        self._call(self._set(lat, lon), timeout=5 if self.active else 25)
        self.point = {"lat": lat, "lon": lon}

    async def _close(self, restore):
        if self._resources is None:
            return False
        async with self._resources:
            if restore:
                await asyncio.wait_for(self._location.clear(), 4)
            return restore

    def stop(self, restore=False):
        try:
            return self._call(self._close(restore), timeout=12)
        finally:
            self._disconnected.set()
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join(timeout=3)


class PlaceSearch:
    def __init__(self):
        self.lock = threading.Lock()
        self.last_request = 0.0
        self.path = DATA / "places.json"

    def find(self, query):
        if not isinstance(query, str):
            raise UserError("请输入地点名称。")
        query = " ".join(query.split())
        if not 2 <= len(query) <= 140:
            raise UserError("请输入 2 至 140 个字符的地名。")
        key = query.casefold()
        with self.lock:
            try:
                cache = json.loads(self.path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                cache = {}
            entry = cache.get(key)
            if entry and time.time() - entry["time"] < 86400:
                return entry["places"]

            time.sleep(max(0, self.last_request + 1.1 - time.monotonic()))
            self.last_request = time.monotonic()
            parameters = urllib.parse.urlencode({"q": query, "format": "jsonv2", "limit": 5})
            request = urllib.request.Request(
                f"https://nominatim.openstreetmap.org/search?{parameters}",
                headers={
                    "User-Agent": "iPhoneLocationPicker/1.0 (Windows desktop map picker)",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7",
                },
            )
            try:
                with urllib.request.urlopen(request, timeout=8) as response:
                    results = json.load(response)
            except (OSError, ValueError) as exc:
                logging.warning("Geocoding unavailable: %s", type(exc).__name__)
                raise UserError("地点搜索暂时不可用。可以拖动地图或用经纬度跳转。") from exc
            places = [
                {"lat": row["lat"], "lon": row["lon"], "label": row["display_name"]}
                for row in results
            ]
            cache[key] = {"time": time.time(), "places": places}
            latest = sorted(cache.items(), key=lambda item: item[1]["time"])[-80:]
            try:
                temp = self.path.with_suffix(".tmp")
                temp.write_text(json.dumps(dict(latest), ensure_ascii=False), encoding="utf-8")
                temp.replace(self.path)
            except OSError:
                logging.exception("Unable to save geocoding cache")
            return places


class LocationApp:
    def __init__(self):
        self._lock = threading.Lock()
        self._phone = None
        self._running = None
        self._clear_target = None
        self._connection_message = ""
        self._places = PlaceSearch()
        self._presets = RoutePresets(DATA / "routes.json")
        self._route_lock = threading.Lock()
        self._route = None
        self._closing = False

    def _state(self):
        running = self._running
        active = running is not None and running.active and (
            not isinstance(running, AndroidLocation) or self._phone == running.phone
        )
        return {
            "phone": self._phone.version if self._phone else None,
            "phoneLabel": self._phone.label if self._phone else None,
            "platform": self._phone.platform if self._phone else None,
            "connectionMessage": self._connection_message,
            "position": dict(running.point) if active else None,
            "canClear": self._clear_target is not None or isinstance(running, AndroidLocation),
        }

    def _response(self, operation):
        with self._lock:
            try:
                message = operation()
                return {"ok": True, "message": message, **self._state()}
            except (UserError, AndroidError) as exc:
                return {"ok": False, "message": str(exc), **self._state()}
            except Exception:
                logging.exception("Location operation failed")
                return {"ok": False, "message": "操作未完成，请检查 USB 连接后重试。", **self._state()}

    def _detect_device(self):
        self._phone = None
        try:
            adb = find_adb(PROJECT)
            android = find_android(adb)
            try:
                ios = asyncio.run(find_phone())
            except PhoneNotFound:
                ios = None
            except AppleServiceUnavailable:
                if not android:
                    raise
                ios = None
            if ios and android:
                raise UserError("检测到 iPhone 和安卓手机。请只保留要测试的那台。")
            self._phone = ios or android
            if not self._phone:
                note = "启用 USB 调试并在安卓手机上允许这台电脑。" if adb else "安卓需要 Windows SDK Platform-Tools（ADB）。"
                raise UserError(f"未检测到已授权的 USB 手机。{note}")
        except (UserError, AndroidError) as exc:
            self._connection_message = str(exc)
            raise
        self._connection_message = ""
        return self._phone

    def status(self, detect=False):
        with self._lock:
            if detect:
                with self._route_lock:
                    moving = self._route and self._route.phase in ("running", "stopping")
                if not moving:
                    try:
                        self._detect_device()
                    except (UserError, AndroidError):
                        pass
            return self._state()

    def refresh(self):
        def action():
            phone = self._detect_device()
            return f"已连接 {phone.label}"

        return self._response(action)

    def _clear(self):
        if isinstance(self._running, AndroidLocation):
            running = self._running
            phone = find_android(find_adb(PROJECT))
            if not phone:
                raise AndroidError("请重新连接原来的安卓手机，再恢复真实定位。")
            running.stop(phone)
            self._running = None
            return
        running, self._running = self._running, None
        if isinstance(running, ReusableLocation):
            try:
                if running.stop(restore=True):
                    self._clear_target = None
                    return
            except Exception:
                logging.exception("Clear on the existing DVT connection failed")
        elif running:
            running.stop()
        if self._clear_target:
            phone = self._clear_target
            run_cli(phone.location_command + ["clear", "--udid", phone.serial], 18, "恢复真实定位")
            self._clear_target = None

    def restore(self):
        self._cancel_route()

        def action():
            self._cancel_route()
            if self._clear_target is None and not isinstance(self._running, AndroidLocation):
                phone = self._detect_device()
                if isinstance(phone, AndroidPhone):
                    return "定位台当前没有开启安卓测试定位。"
                self._clear_target = phone
            self._clear()
            return "已结束测试定位。"

        return self._response(action)

    def apply(self, lat, lon, map_radius=None):
        def action():
            with self._route_lock:
                if self._route and self._route.phase in ("running", "stopping"):
                    raise UserError("请先停止顺序定位，再发送单点。")
            latitude = coordinate(lat, Decimal(90))
            longitude = coordinate(lon, Decimal(180))
            radius = None
            if type(map_radius) in (float, int) and 0 < map_radius < float("inf"):
                radius = map_radius
            return self._send_point(latitude, longitude, radius)

        return self._response(action)

    def _send_point(self, latitude, longitude, radius=None, *, expected_device=None):
        started = time.perf_counter()
        phone = self._phone if expected_device else self._detect_device()
        if expected_device and phone != expected_device:
            raise UserError("USB 设备已更换，请刷新连接后重新播放。")
        running = self._running
        if isinstance(phone, AndroidPhone):
            if self._clear_target or (running and running.phone != phone):
                self._clear()
                running = None
            if running is None:
                running = self._running = AndroidLocation(phone)
            try:
                running.set(latitude, longitude)
            except AndroidError:
                try:
                    self._clear()
                except AndroidError:
                    logging.warning("Android test provider cleanup needs a reconnect")
                raise
            running.point["mapRadius"] = radius
            elapsed = round((time.perf_counter() - started) * 1000)
            return f"坐标已发送至 Android GPS、网络与融合定位 · {elapsed} 毫秒，持续刷新中。"
        if isinstance(running, AndroidLocation):
            self._clear()
            running = None
        if isinstance(running, ReusableLocation):
            if running.active and running.phone == phone:
                try:
                    running.set(latitude, longitude)
                except Exception:
                    logging.exception("Location update failed on the existing DVT connection")
                    if expected_device:
                        raise UserError("发送定位失败，顺序定位已停止。请检查 USB 连接。") from None
                else:
                    running.point["mapRadius"] = radius
                    elapsed = round((time.perf_counter() - started) * 1000)
                    logging.info("Location sent using existing connection in %d ms", elapsed)
                    return f"坐标已发送 · {elapsed} 毫秒。手机地图刷新时间另计。"
            self._running = None
            try:
                running.stop()
            except Exception:
                logging.exception("Could not close the interrupted DVT connection")

        detected = asyncio.run(find_phone()) if expected_device else phone
        if detected != phone:
            raise UserError("USB 设备已更换，请刷新连接后重新播放。")
        if self._clear_target and (self._clear_target != phone or phone.version_parts < (17, 4)):
            self._clear()
        if phone.version_parts >= (16,):
            mode = run_cli(["amfi", "developer-mode-status", "--udid", phone.serial], 12, "读取开发者模式")
            if mode.lower() != "true":
                raise UserError("请在 iPhone 设置中打开开发者模式，然后重试。")
        run_cli(["mounter", "auto-mount", "--udid", phone.serial], 65, "挂载开发者镜像")
        if phone.version_parts >= (17, 4):
            running = ReusableLocation(phone)
            self._clear_target = phone
            self._running = running
            try:
                running.set(latitude, longitude)
            except Exception as exc:
                logging.exception("Could not send location on a new DVT connection")
                self._clear()
                raise UserError("无法建立定位连接，请重新插接 USB 后重试。") from exc
        else:
            running = RunningLocation(phone, latitude, longitude)
            self._running = running
            self._clear_target = phone
            if not running.ready():
                logging.warning("Location session failed: %s", bytes(running.data[-1200:]).decode("utf-8", "replace"))
                self._clear()
                raise UserError("iPhone 未确认位置指令，请保持 USB 连接后重试。")
        running.point["mapRadius"] = radius
        elapsed = round((time.perf_counter() - started) * 1000)
        logging.info("Location sent on new connection in %d ms", elapsed)
        return f"坐标已发送 · {elapsed} 毫秒。打开手机地图查看。"

    def route_presets(self):
        try:
            return {"ok": True, "presets": self._presets.list()}
        except PresetError as exc:
            return {"ok": False, "message": str(exc)}

    def route_load(self, route_id):
        try:
            route = self._presets.load(route_id)
            points, interval = route_parameters(route["points"], route["interval"])
            return {"ok": True, "route": {**route, "points": points, "interval": interval}}
        except (PresetError, UserError) as exc:
            return {"ok": False, "message": str(exc)}

    def route_save(self, route_id, name, points, interval, distance_meters=None, venue_id=VENUE_IDS[0]):
        try:
            if venue_id not in VENUE_IDS:
                raise UserError("请选择已登记的场地。")
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 64:
                raise UserError("请输入 1 至 64 字的预设名称。")
            points, interval = route_parameters(points, interval)
            if distance_meters is not None and (type(distance_meters) not in (int, float) or not 0 <= distance_meters < math.inf):
                raise UserError("路线总路程无效，请重新生成路线。")
            saved_id, presets = self._presets.save(route_id, name.strip(), points, interval, distance_meters, venue_id)
            return {"ok": True, "id": saved_id, "presets": presets}
        except (PresetError, UserError) as exc:
            return {"ok": False, "message": str(exc)}

    def route_delete(self, route_id):
        try:
            return {"ok": True, "presets": self._presets.delete(route_id)}
        except PresetError as exc:
            return {"ok": False, "message": str(exc)}

    def route_start(self, points, interval, venue_id=VENUE_IDS[0]):
        try:
            if venue_id not in VENUE_IDS:
                raise UserError("请选择已登记的场地。")
            points, interval = route_parameters(points, interval)
        except UserError as exc:
            return {"ok": False, "message": str(exc)}
        with self._lock, self._route_lock:
            if self._closing or not self._phone:
                return {"ok": False, "message": "请连接并解锁手机，再刷新连接。"}
            if self._route and self._route.phase in ("running", "stopping"):
                return {"ok": False, "message": "已有路线在播放。"}
            job = RouteJob(points, interval, self._phone, venue_id=venue_id)
            self._route = job
            threading.Thread(target=self._play_route, args=(job,), daemon=True, name="route-playback").start()
            return {"ok": True, "playback": job.snapshot()}

    def route_status(self, include_route=False):
        with self._route_lock:
            if not self._route:
                return None
            snapshot = self._route.snapshot()
            if include_route and snapshot["phase"] in ("running", "stopping"):
                snapshot.update(points=self._route.points, interval=self._route.interval)
            return snapshot

    def _cancel_route(self):
        with self._route_lock:
            job = self._route
            if job and job.phase == "running":
                job.cancel.set()
                job.phase = "stopping"
                job.message = "正在停止发送…"
            return job.snapshot() if job else None

    def route_stop(self):
        return self._cancel_route()

    def _play_route(self, job):
        due = None
        error = None
        try:
            for index, point in enumerate(job.points):
                if due is not None:
                    while not job.cancel.is_set():
                        remaining = due - time.monotonic()
                        if remaining <= 0 or job.cancel.wait(min(remaining, 3600)):
                            break
                with self._lock:
                    if job.cancel.is_set() or self._closing:
                        break
                    if job.sent and (not self._running or not self._running.active):
                        raise UserError("手机连接已中断，顺序定位已停止。")
                    self._send_point(point["lat"], point["lon"], expected_device=job.target)
                    sent_at = time.monotonic()
                with self._route_lock:
                    job.sent += 1
                    if not job.cancel.is_set():
                        job.message = f"已发送 {job.sent} / {len(job.points)} 个点"
                # Anchor the first interval to a successful send. Rebase after a missed interval
                # to preserve order and avoid sending several overdue points together.
                if index + 1 < len(job.points):
                    next_point = job.points[index + 1]
                    gap = next_point["time"] - point["time"] if "time" in point else job.interval
                    if due is None or sent_at >= due + gap:
                        due = sent_at
                    due += gap
        except (UserError, AndroidError) as exc:
            error = str(exc)
        except Exception:
            logging.exception("Route playback failed")
            error = "顺序定位发送失败，请检查 USB 连接。"
        finally:
            with self._route_lock:
                if error:
                    job.phase, job.message = "error", error
                elif job.cancel.is_set():
                    job.phase, job.message = "stopped", f"已停止，已发送 {job.sent} / {len(job.points)} 个点。"
                else:
                    job.phase, job.message = "completed", f"已发送全部 {job.sent} 个点，定位停在最后一点。"

    def search(self, query):
        try:
            return {"ok": True, "places": self._places.find(query)}
        except UserError as exc:
            return {"ok": False, "message": str(exc)}
        except Exception:
            logging.exception("Search failed")
            return {"ok": False, "message": "搜索暂时不可用。"}

    def _shutdown(self):
        self._cancel_route()
        with self._lock:
            self._closing = True
            self._cancel_route()
            try:
                self._clear()
            except Exception:
                logging.exception("Unable to restore location on close")


def create_web_app():
    from bottle import Bottle, HTTPResponse, static_file

    website = Bottle()
    # Use content versions for assets that a previous WebView session may have cached.
    version = hashlib.sha256(b"".join(path.read_bytes() for path in sorted(WEB.iterdir())
                                   if path.suffix in (".html", ".js", ".css", ".svg"))).hexdigest()[:16]
    page = (WEB / "index.html").read_text(encoding="utf-8")
    page = re.sub(r'((?:src|href)=")([^":?]+\.(?:js|css|svg|ico))(")',
                  lambda match: f'{match[1]}{match[2]}?v={version}{match[3]}', page)

    @website.get("/")
    @website.get("/<filename:path>")
    def serve(filename="index.html"):
        result = HTTPResponse(page, content_type="text/html; charset=UTF-8") if filename == "index.html" else static_file(filename, root=str(WEB))
        # Set headers on the returned response: bottle.static_file replaces the global response.
        result.set_header("Cache-Control", "no-store, no-cache, must-revalidate")
        result.set_header("Pragma", "no-cache")
        result.set_header("Expires", "0")
        return result

    return website


def main():
    import webview

    DATA.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        filename=DATA / "app.log", encoding="utf-8", level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    with open(DATA / "window.lock", "a+b") as lock_file:
        lock_file.seek(0)
        try:
            msvcrt.locking(lock_file.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            raise UserError("定位台已经打开，请切换到现有窗口。") from None
        api = LocationApp()
        webview.create_window(
            "定位台 · 三场地版", create_web_app(), js_api=api,
            width=1250, height=820, min_size=(810, 650), background_color="#eef2f4",
            http_port=42001,
        )
        try:
            webview.start(
                gui="edgechromium", http_server=False, private_mode=False,
                icon=str(WEB / "location-icon.ico"),
                storage_path=str(DATA / "webview"), debug=False,
                user_agent="iPhoneLocationPicker/1.0 (Windows; OpenStreetMap desktop map picker)",
            )
        finally:
            api._shutdown()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        import ctypes

        logging.exception("Application startup failed")
        message = str(exc) if isinstance(exc, UserError) else "无法启动定位台。请检查项目虚拟环境和 Edge WebView2。"
        ctypes.windll.user32.MessageBoxW(None, message, "定位台", 0x10)
