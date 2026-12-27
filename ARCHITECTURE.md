[返回主页](README.md) · [图文版 DOCX](定位台开发者技术说明.docx) · [文件与函数索引](项目结构与函数索引.md)

> 下文记录三场地便携版的设计与验证。源码版先运行 `Setup.cmd`，将命令中的 `.runtime\python\python.exe` 换为 `.venv\Scripts\python.exe`。文件清单检查仅用于便携包。图 1、图 2 见图文版。

# 定位台开发者技术说明

本版内置上海财经大学武东田径场和浙江大学紫金港东、西田径场。紫金港两场同屏，深绿色“当前”标签指示选点和路线计算所用的场地。

### 首次运行与接手检查

1　完整解压。在可写目录打开 LocationDesk.exe。包内含 Python 3.12 x64 和 ADB。运行 Check-Environment.cmd 检查 .NET 和 Edge WebView2 环境。

2　检查三个预设。首次启动进入上财武东。依次选择二号西场、三号东场，切换“地图”和“卫星”。青线为最内圈，棕线为最外圈，虚线标明遮挡或推断区段。

3　验证本地模拟。进入“顺序定位”，展开“模拟跑步路线”。选择策略并生成，核对题头里程和点数。浏览、切换、生成和保存都无需连接手机。

> 系统需装 .NET Framework 4.8 和 WebView2。location_ui 是程序实际加载的源码，developer 存放启动器源码、校准记录、回归脚本和打包脚本。逐文件入口见根目录《项目结构与函数索引》。

## 1　场地识别与双图层核对

[浙江大学场馆介绍](https://tyys.zju.edu.cn/redir.php?catalog_id=172636)列出两座 400 米田径场，西场是人工草坪，东场是天然草坪。先在程序的 OpenStreetMap 底图核对[西田径场](https://www.openstreetmap.org/way/161322822)和[东田径场](https://www.openstreetmap.org/relation/14296233)，再对照卫星图上的草坪、两场之间的看台和东侧道路。

|  |  |
| --- | --- |

### 场地参数与来源

| 预设和场地 | 程序标识 | WGS84 参考点（纬度，经度） | 南偏东 |
| --- | --- | --- | --- |
| 一号　上财武东 | sufe-wudong | 31.3059975，121.4932500 | 24.500° |
| 二号　紫金港西 | zju-zjg-west | 30.3073966，120.0770467 | 9.796° |
| 三号　紫金港东 | zju-zjg-east | 30.3076103，120.0784606 | 9.321° |

> 上财参考点取自既有轮廓。浙大两场采用独立拟合的中心。角度从正南向东取正，小数位用于复算。

上财武东采用定位台卫星模式实际使用的 Esri World Imagery 19 级瓦片。12 张瓦片的编号、摘要和轮廓断面见 [武东复核数据](developer/calibration-wudong.json)。在局部 WGS84 米制坐标中，以长轴偏角 24.5°、半直道 42.195 米为参考，沿北弯、西直道、南弯、东直道各取 96 个横断面。直道按蓝色铺装与相邻地表的色差判读，弯道内侧结合亮度变化。剔除低对比度、树冠和铺装交接等不可判读区。偶数断面用于拟合，奇数断面留作验证。内外沿分别以 32 个周期三次插值节点拟合，采用 0.35 米 Huber 阈值和二阶差分平滑，遮挡区插值并用虚线提示。

| 图层 | 拟合 / 留出 | 旧版中位误差 | 重绘中位误差 | 重绘 P90 | 最大值 |
| --- | --- | --- | --- | --- | --- |
| 内沿 | 169 / 165 | 1.63 米 | 0.11 米 | 0.34 米 | 1.65 米 |
| 外沿 | 152 / 152 | 1.41 米 | 0.35 米 | 1.05 米 | 2.82 米 |

误差为留出影像边缘点到对应折线的最近距离。外沿按蓝色跑道铺装的边缘取点，东侧可能包括道外缓冲区。统计不代表实地定位精度，树影下也没有独立观测。运行 `developer/verify-calibration.py` 可从 GeoJSON 重算留出误差。可对照[上财场馆指南](https://sports.sufe.edu.cn/63/a8/c1930a222120/page.htm)和[上财影像元数据](https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2026_r12/MapServer/4/query?where=1%3D1&geometry=121.49325,31.3059975&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=false&f=pjson)核查场地。

西场底图对象描述整块场地，东场是含内外环的多边形关系。外包框与影像拟合中心分别相距 5.02 米和 3.76 米。不能据此平移整张底图。

> 地图切换只替换瓦片。程序按相同坐标重绘图层，卫星图需联网。断网时仍可查看矢量圈线、操作预设和运行本地模型。

## 2　紫金港跑道的影像校准

本次使用[西场影像元数据](https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2026_r12/MapServer/4/query?where=1%3D1&geometry=120.07708,30.30736&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=false&f=pjson)与[东场影像元数据](https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2026_r12/MapServer/4/query?where=1%3D1&geometry=120.07846,30.30758&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=false&f=pjson)中标记为 2025 年 1 月 6 日的卫星影像，并以[历史图层](https://www.arcgis.com/home/item.html?id=33ad336639c24e7b879de1e81cdfa667)中 2024 年 1 月 28 日的影像核对分道线和遮挡。历史影像署名为 Esri、Maxar。

### 从边缘到中心与方向

每场在西直道、东直道、北弯和南弯各设 32 个断面。对影像做双线性插值，每条断面取相邻 15 条剖面的均值。西场直道用红绿通道差的过零点识别草坪边界，东场直道用亮度下降沿，弯道用亮度上升沿。东场 10 条断面对比度不足，未参加拟合或核对。

按[世界田联设施手册图 2.2.1.1a](https://worldathletics.org/responsive/download/downloaddirect?filename=7d39b677-8043-45f4-89f4-6c8814023057.pdf&urlslug=Track%2Band%2BField%2BFacilities%2BManual%2B2019%2BEdition%2B-%2BChapters%2B1-3#page=28)，固定直道长 84.39 米、内沿半径 36.50 米。断面按原始序号奇偶分组，一组拟合中心东西位移、南北位移及朝向，另一组留作核对。采用阈值 0.45 米的 Huber 损失降低异常点权重。

设 u 是相对拟合中心的纵向坐标，v 是横向坐标。内沿有符号残差以米计，核对时取其绝对值。

```powershell
r = √[v² + max(0, |u| − 42.195)²] − 36.50
```

### 留出点与影像边缘的距离

| 位置 | 西场点数 | 中位 / P90 / 最大值（米） | 东场点数 | 中位 / P90 / 最大值（米） |
| --- | --- | --- | --- | --- |
| 西直道 | 16 | 0.28 / 0.45 / 0.69 | 16 | 0.29 / 0.43 / 0.48 |
| 东直道 | 16 | 0.25 / 0.50 / 0.56 | 16 | 0.58 / 0.75 / 1.04 |
| 北弯 | 16 | 0.54 / 0.88 / 0.99 | 16 | 0.31 / 0.80 / 1.46 |
| 南弯 | 16 | 0.93 / 1.25 / 1.47 | 11 | 0.37 / 2.74 / 3.49 |
| 全场 | 64 | 0.37 / 0.98 / 1.47 | 59 | 0.36 / 0.79 / 3.49 |

> P90 是第 90 百分位数。两场拟合点分别为 64 和 59 个。留出点位于同一影像，邻近断面可能相关。

南弯受树影和设施影响，东场最大偏差达 3.49 米。影像元数据给出的源分辨率为 0.34 米，SRC_ACC 为 8.47 米。以上残差只反映图上贴合度。两场外沿按 8 × 1.22 米估算，尚无外沿实测点或地面控制点可验证绝对精度。

## 3　投影、跑道长度与运动模型

### 把地图坐标转换成跑道里程

running-course.js 在各场地原点计算 WGS84 椭球的经纬方向米制比例。局部 x 轴向东、y 轴向北。Leaflet 使用 [纬度, 经度]，导出的 GeoJSON 使用 [经度, 纬度]。缩放等级只影响画面。

里程 s 以 400 米为周期。从西直道起点依次经过西直道、南弯、东直道、北弯。在相同的分段进度取内沿 A 和外沿 B。横向偏移 d 从参考线向外取正，按下式取得点 P。

```powershell
f = min(1, max(0, (d + 0.30) / 9.76))　　　 P = A + f × (B − A)
```

反向选点时，project() 先每米搜索最近横断面，再在前后各 1 米内做 32 次黄金分割搜索。起终点距当前跑道投影区域超过 1.25 米时，界面提示重选。

### 参考线与边界的周长

| 场地 | 内沿（米） | 参考线（米） | 外沿（米） | 断面宽度（米） |
| --- | --- | --- | --- | --- |
| 上财武东 | 397.797 | 399.842 | 464.549 | 9.56 至 13.49 |
| 紫金港西 | 398.116 | 400.001 | 459.440 | 9.76 |
| 紫金港东 | 398.116 | 400.001 | 459.440 | 9.76 |

> 数值由密集采样积分得到。浙大参考线半径为 36.80 米。上财按重绘轮廓的局部宽度插值，参考线约 399.84 米。三处的 400 米均是里程参数的周期。

### 全程配速怎样控制总用时

running-model.js 按完整圈数和方向展开起终点之间的剩余里程。换道间距、步行间距与长度使用对数正态抽样。跑速及偏线使用 Matérn 3/2 高斯随机场，相关距离控制波动延续多远。过渡用五次平滑函数 10t³ − 15t⁴ + 6t⁵。

按不超过 0.45 米的里程步长加密，投影后累加相邻点的米制距离得到 D。包含走路、换道的目标总时间 T = D × 每公里秒数 / 1000。无步行时直接缩放跑速，有步行时做 42 次二分。若步行已占满目标时间，则明确报错。

## 4　两种采样策略和可复算样本

运行模拟前，run-simulation.js 读取表单、起终点和当前场地。种子为 0 到 4,294,967,295 的整数，留空时由浏览器抽取。模型把种子拆成多个伪随机序列，分别驱动速度、步行和观测。固定种子可用于同一版本和运行环境的回归。

### 顺序点怎样产生

原有跑步轨迹。 sampleRunningRoute() 从零秒开始，按设定的时间间隔在基础过程上插值，补上精确终点。地图预览使用加密后的路径，列表按采样间隔保留点。

带定位偏差。 running-observation.js 按整秒建立合成观测，另保留结束时刻。普通抖动使用一阶自回归过程，相关系数为 0.62。模型把中断分散到不同里程段，恢复时加入衰减偏移。缺测期间不补点，采样保留中断两端，按时间去重排序。

偏差模式的 2 秒表示目标采样间隔，相邻记录可能相隔 1 秒或更久。断点标记只控制连线。总路程和全程配速取自基础运动过程，不累加观测跳变。这些参数用于合成测试，未按具体手机或真实用户的定位误差分布校准。

### 同一套输入的回归结果

以下使用明确指定的输入值，完整 3 圈，起终点同为里程 0，配速每公里 5 分 30 秒，采样 2 秒。在“跑速与换道分布”中填写种子 20261224。偏差模式使用 100% 幅度和 28 米常规中断间距。

| 场地 | 模型距离（米） | 总用时（秒） | 原轨迹点数 | 偏差点数 | 中断次数 |
| --- | --- | --- | --- | --- | --- |
| 上财武东 | 1,294.92 | 427.32 | 215 | 185 | 42 |
| 紫金港西 | 1,286.66 | 424.60 | 214 | 185 | 42 |
| 紫金港东 | 1,286.66 | 424.60 | 214 | 185 | 42 |

> 完整参数及序列摘要见 developer/reference-results.json。两块浙大跑道使用相同尺寸，不同中心与角度只改变坐标。相同种子下，长度和点数一致，坐标序列摘要不同。

### 如何追查编号或里程差异

核对场地、种子、模式和起点。地图隐藏重叠编号，列表每页 30 点。改间隔会让现有点按固定间隔播放。重新抽样需再次生成。

## 5　程序结构、数据格式与设备边界

LocationDesk.exe 以相对路径启动 pythonw.exe。Bottle 提供本地页面，配置端口为 42001。pywebview 通过 LocationApp 向窗口提供设备接口。

### 维护时从哪里入手

| 任务 | 文件与入口 |
| --- | --- |
| 注册场地 | 上财轮廓存放在 wudong-track.js。tracks.js 的场地标识须与 app.py 的 VENUE_IDS 一致。 |
| 底图和视图 | track-layers.js 绘制两场，map-views.js 保存启动视图，app.js 的 changeVenue() 处理场地切换。 |
| 轨迹计算 | run-simulation.js 管理表单。running-model.js 计算运动，running-course.js 投影，running-observation.js 模拟观测。 |
| 路线与设备 | routes.js 编辑、保存和轮询。route_presets.py 负责原子写入。app.py 负责调度和 iOS 会话，android_location.py 处理 Android。 |

> 后端文件位于 location_ui，前端文件位于其 web 子目录，随包提供 Leaflet 1.9.4。

### 2.1 版的模拟参数预设

成功生成后，程序自动记住本场地的起终点和「终点同起点」开关，以及最近使用的圈数、全程配速。下次打开时直接回填，无需先命名保存。切换场地时优先保留本次会话的草稿。若上次为 0 圈且新场地起终点重合，保留默认圈数。旧版没有记录的参数需先成功生成一次。 自动记录键为 `location-desk.last-run.v1`，命名预设与自动记录分开保存。只在 `useGenerated()` 成功接收完整结果后更新。恢复不会生成顺序点或触发设备操作。

`run-presets.js` 负责两组命名预设。使用 WebView2 的 localStorage，以名称和参数对象组成的二元组数组存储。`run-simulation.js` 负责读取和应用表单值，两个策略共用同一份输入。

| 存储键 | 记录内容 |
| --- | --- |
| `location-desk.run-presets.v1.endpoints.<venueId>` | `start`、`finish` 分别保存参考里程 `station` 和横向偏移 `offset`，单位为米。`closed` 记录终点同起点。 |
| `location-desk.run-presets.v1.training` | `laps` 为 0 至 100 的整数，`paceSeconds` 为每公里 60 至 3600 秒的整数。 |

切换场地时刷新两组列表。修改参数后取消原选中状态，已保存记录保持不变。加载不生成、不播放，也不改变方向、模拟策略、采样间隔和随机种子。损坏的记录组会阻止该组写入，手动输入和其他预设仍可用。已有路线的 `routes.json` 格式保持不变。回归脚本 `developer/verify-ui.cjs` 覆盖跨场地隔离、刷新、覆盖、组合、删除和异常存储。

### 顺序点与预设

routes.json 根对象含 version = 1 和 routes 数组。路线含 id、name、venueId、interval、points 和可选的总距离 distanceMeters。点的 lat、lon 使用十进制字符串，服务端统一为 7 位小数，纬度绝对值上限 85.0511288，经度上限 180。

若含 time，全列从 0 秒起严格递增。若含 distanceMeters，全列从 0 米起且不递减。breakBefore 为布尔值。增删或重排点后，编辑器清除原采样时序和模型距离，再从点列估算距离。旧路线缺少 venueId 时归入上财，跨场地覆盖会失败。

### 播放确认与异常处理

route_start() 固定设备和场地。_play_route() 用单调时钟按采样时间差或固定间隔发送，滞后一个间隔时重新计时。前端约每 350 毫秒轮询 route_status()。

> 题头进度按发送成功的点计算。手机应用可能使用缓存或其他位置来源。本次以替身设备测试接口和时序，未做真机端到端测试。

## 6　本地复核和重新打包

在解压后的 LocationDesk 根目录打开 PowerShell。修改源码之前先验证完整性。

### 不用连接手机的检查

```powershell
$py = '.\.runtime\python\python.exe'
& $py -E -s -B developer\verify-files.py
& $py -E -s -B developer\verify-calibration.py
& $py -E -s -B developer\verify-backend.py
& $py -E -s -B developer\verify-window.py
```

| 复核对象 | 通过条件 |
| --- | --- |
| 文件与校准 | 清单内的文件摘要一致。两场校准重算出归档中心和朝向，六条 GeoJSON 边界闭合。西场和东场的留出点分别为 64 和 59 个。 |
| 后端与窗口 | 四组后端测试通过。隐藏 WebView2 自检返回 ok = true，内置场地 3 个，紫金港同屏标签 2 个。报告写入 .runtime/verify-window.json。 |
| 模型和浏览器 | 每场 141 个投影往返点和 8 组运动参数。检查两种策略、旧预设迁移、场地隔离、离线模式和 810 × 650 窗口。 |

> 可选开发检查需另备 Node.js，本版使用 24.24.0。界面测试还需 Playwright 和 Chromium。

```powershell
node developer\verify-model.cjs --check
node developer\export-geojson.cjs --check
node developer\verify-ui.cjs
```

### 校准更新与交接

西场 calibration.json 和东场 calibration-east.json 包含原图地址与摘要。用 NumPy 和 Pillow 运行 extract-transects.py，传入原 JPEG 核对断面。影像更新须重建基准。几何改动后去掉 --check 重新导出 GeoJSON，并复核差异。

仅修改网页或 Python 时可直接打包。修改启动器或图标时先运行下列第一行。输出在 dist 目录，成品名为 LocationDesk-Windows-x64-portable.zip。

```powershell
.\developer\build-launcher.cmd
& $py -E -s -B developer\package.py
```

> 共享时使用新打包的 ZIP，排除 .runtime/location-ui 下的用户文件。版本清单见 dependencies.json，第三方组件来源见《使用说明》。
