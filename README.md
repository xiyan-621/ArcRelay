# ArcRelay

Windows 桌面地图工具，用于叠加跑道边界、模拟带时间戳的路线，在自有或已获授权的设备上测试位置回放。程序窗口和启动器沿用「定位台」与 LocationDesk 名称。

[使用说明](使用说明.txt) · [技术说明](ARCHITECTURE.md) · [历史图文版 Word（2.0）](定位台开发者技术说明.docx) · [文件与函数索引](项目结构与函数索引.md) · [场地 GeoJSON](developer/tracks.geojson)

## [下载 Windows x64 免安装便携版 ↓](https://github.com/xiyan-621/ArcRelay/releases/download/v2.1.0/LocationDesk-Windows-x64-portable.zip)

**v2.1.0 · 98.3 MiB · Windows 10 / 11（Intel 或 AMD 64 位）**　[发布说明与 SHA-256 校验值](https://github.com/xiyan-621/ArcRelay/releases/tag/v2.1.0)

1. 点击上方链接，下载 `LocationDesk-Windows-x64-portable.zip`，完整解压到一个可写目录。
2. 打开解压后的 `LocationDesk` 文件夹，双击 **`LocationDesk.exe`**。请保留同目录的 `.runtime` 和其他文件。

便携版已带 Python、运行依赖和 ADB，无需运行 `Setup.cmd`。系统需要 .NET Framework 4.8 和 Edge WebView2 Runtime。打不开时可运行 `Check-Environment.cmd` 检查。连接手机另需相应的 USB 驱动和授权。

## 从源码运行（开发者）

1. 使用 Windows 10 或 11 x64，安装 [Python 3.12 x64](https://www.python.org/downloads/windows/) 和 Python Launcher（`py`）。系统需有 [.NET Framework 4.8](https://dotnet.microsoft.com/download/dotnet-framework/net48) 与 [Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. 选择 **Code → Download ZIP**，完整解压至可写目录。也可以使用 `git clone https://github.com/xiyan-621/ArcRelay.git`。
3. 首次双击 `Setup.cmd`，等待联网安装完成。脚本在项目内创建 `.venv`，按 [requirements.txt](requirements.txt) 安装依赖。以后直接打开 `LocationDesk.exe` 或 `Start-Location.cmd`。
4. 启动失败时运行 `Check-Environment.cmd`。启动器的 [C# 源文件](developer/LocationDesk.cs) 和 [编译脚本](developer/build-launcher.cmd) 随项目提供。

仓库提供源码和启动器。技术文档中提到的便携包另含 Python、ADB 和文件校验清单。`dependencies.json` 记录交接时的依赖版本，安装脚本只固定直接依赖。

## 模拟参数预设

成功生成后，程序自动记住本场地的起终点和「终点同起点」开关，以及最近使用的圈数、全程配速。下次打开时直接回填，无需先命名保存。切换场地时优先保留本次会话的草稿。若上次为 0 圈且新场地起终点重合，保留默认圈数。旧版没有记录的参数需先成功生成一次。

在 **顺序定位 → 模拟跑步路线** 中，可以分别保存两组常用参数，重新打开程序后仍可调用。

| 预设 | 保存内容 | 适用范围 |
| --- | --- | --- |
| 起终点 | 起点和终点在跑道上的位置、横向偏移、终点同起点开关 | 仅当前场地 |
| 圈数与配速 | 完整圈数、包含步行的全程配速 | 全部场地 |

先在地图上选点或填写参数，再点对应一行的「保存」，输入名称并确认。同名保存会询问是否覆盖。下次从两个下拉框分别选择，核对参数后点击「生成跑步路线」。选择不会替换已有顺序点，也不会自动播放。删除预设会保留当前表单值。

预设保存在当前安装目录的本地 WebView 数据中。升级便携版前关闭旧程序，保留原目录作备份。需要沿用本机设置时，可在同一台电脑将旧版的 `.runtime/location-ui/` 复制到新解压的 `LocationDesk/.runtime/` 下，首次启动前完成。请勿把个人数据一起分发。

## 第一次试用

首次启动显示上海财经大学武东田径场。选择浙大紫金港西场或东场，确认绿色「当前」标签，再切换卫星底图核对边界。进入「顺序定位 → 模拟跑步路线」，选起终点、圈数和全程配速，生成后核对题头里程和编号点。切换到带定位采样偏差的模式，可以比较两种记录的点列和长度。

- **场地**　上财武东按当前 Esri 卫星图层重绘，参考线约 399.84 米。旧的顺序点保持原坐标，沿用新轮廓需重新生成。紫金港东西两场独立拟合位置和方向，外沿按八道估算。虚线表示遮挡或推断段。影像拟合残差不能当作实地测量精度。
- **数据**　预设、搜索缓存和日志保存在本机 `.runtime/location-ui/`。分享项目时请排除此目录。在线瓦片和地名搜索会向相应服务发出请求。
- **设备**　预览和保存无需手机。使用 iOS 设备需驱动与配对信任。Android 需授权 USB 调试并提供 [Platform-Tools](https://developer.android.com/tools/releases/platform-tools)，可将 adb 所在目录加入 PATH。设备接口确认发送与手机上的应用采用坐标是两个独立环节。

## 开发与复核

在项目根目录用 PowerShell 执行。前两项使用安装好的 Python 环境，后两项需要 Node.js。测试使用本地数据与设备替身。

```powershell
.\.venv\Scripts\python.exe -B developer\verify-backend.py
.\.venv\Scripts\python.exe -B developer\verify-calibration.py
node developer\verify-model.cjs --check
node developer\export-geojson.cjs --check
```

要复核界面、更新场地或构建便携包，请读 [技术说明](ARCHITECTURE.md)。打包脚本要求另行准备 `.runtime/python/` 的完整 Python 3.12 x64 环境和 `.runtime/android/platform-tools/` 的平台工具及许可文件，所需文件见 [package.py](developer/package.py)。

## 来源与许可

地图数据 © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)。卫星底图使用 Esri World Imagery，影像署名和第三方依赖说明见 [使用说明](使用说明.txt)。保留 [Leaflet 许可证](location_ui/web/vendor/LICENSE)。其他第三方组件适用各自许可。仓库原创部分暂未指定开源许可证。
