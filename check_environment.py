import importlib.metadata
import platform
import sys
from pathlib import Path

print("Windows version:", platform.platform())
print("Architecture:", platform.machine())
print("Python:", sys.executable)
print("Python bits:", 64 if sys.maxsize > 2**32 else 32)
for name in ["pymobiledevice3", "pywebview", "pythonnet", "bottle"]:
    print(name, importlib.metadata.version(name))
try:
    from webview.platforms import edgechromium
    from Microsoft.Web.WebView2.Core import CoreWebView2Environment
    version = CoreWebView2Environment.GetAvailableBrowserVersionString()
    print("WebView2 Runtime:", version or "MISSING")
except Exception as exc:
    print("WebView2/.NET check failed:", str(exc))
print("ADB bundled:", (Path(__file__).parent / ".runtime/android/platform-tools/adb.exe").is_file())
print("Apple USB drivers must be installed separately when using iPhone.")
