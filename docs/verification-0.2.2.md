# 0.2.2 · 平滑启停、主题控件和透明歌词

2026-12-18。[构建步骤](build.md) · [0.2.1 验证记录](verification-0.2.1.md) · [曲库和播放引擎](research-0.2.0.md)

## 交互与实现

### 频谱、封面和灯带

参考 [audioMotion-analyzer](https://github.com/hvianna/audioMotion-analyzer)、[frame-damp](https://github.com/x1ee7/frame-damp) 和 [Web Animations API 的 updatePlaybackRate](https://developer.mozilla.org/en-US/docs/Web/API/Animation/updatePlaybackRate)。复用原来的音频总线分析器和灯带纹理。用与帧率无关的阻尼控制形变、亮度和旋转速度。光谱和素线的横向波形在同一个画布里从静止曲线连续过渡到音频驱动的曲线。音频暂停立即生效，视觉保留短暂惯性。

光谱的彩边保持独立的低速动画。低音冲击、响度和高频共同调整同一动画的播放速率，相位随暂停和恢复继续。低功耗、律动幅度为零或系统减少动态效果时会关闭动效。播放状态变化时只更新当前行的指示，避免重建整张列表。

### 菜单、音量和小屏布局

对比 [Choices.js](https://github.com/Choices-js/Choices) 与 [Floating UI](https://github.com/floating-ui/floating-ui)。采用 MIT 许可的 @floating-ui/dom 1.8.0、core 1.8.0 和 utils 0.2.12，负责弹出位置、翻转、避让与可用高度。复用原生选择字段的值与变更事件，配合 [Popover API](https://developer.mozilla.org/en-US/docs/Web/API/Popover_API) 和[组合框交互规范](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/)，在按钮和对话框中使用同一套主题菜单。支持方向键、回车、Esc、点选和 Android 返回。旧 WebView 与强制颜色模式可退回系统选择器。

参考[范围控件](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/range)与[滑钮样式](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Selectors/%3A%3A-webkit-slider-thumb)。保留原生范围输入、键盘和触摸行为。控制栏音量与「音效与输出」共用主题设计和读数，均衡器按零点显示增减。空曲库的两个按钮共享尺寸，单独约束图标。横屏保留可点击空间，小屏将淡化参数合并成一行。

Android 参照 [AndroidX EdgeToEdge](https://github.com/androidx/androidx/blob/androidx-main/activity/activity/src/main/java/androidx/activity/EdgeToEdge.kt) 和[系统栏适配说明](https://developer.android.com/develop/ui/views/layout/edge-to-edge)处理界面留白与图标对比度。沿用平台接口，状态栏、底部导航和横屏侧边导航按当前主题切换。无需增加权限。

### Windows 透明桌面歌词

参考常见桌面播放器的浮词、悬停工具与锁定交互，对照 [SPlayer](https://github.com/SPlayer-Dev/SPlayer)、[EasyDesktopLyrics](https://github.com/Zydr114/EasyDesktopLyrics)、[LayeredWindow 示例](https://github.com/dhpoware/LayeredWindow) 和 [UpdateLayeredWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-updatelayeredwindow)。使用现有 WinForms 宿主和 GDI+ 按像素绘制字形、描边与阴影。透明空白允许鼠标穿过，工具条只在悬停时出现。锁定后文字本身也允许点击穿透，通过托盘菜单解锁。双行显示当前句和下一句，未使用逐字时间戳。

### 文件和快速切歌

参考 [本地 M3U 相对路径讨论](https://github.com/Rello/audioplayer/issues/325) 与既有的曲库摘要机制。NCM 仅作为本地文件引用保存在曲库和歌单中，不解密。连续播放、随机播放和车机可播放列表均跳过这种条目。

按 [Mediabunny 输入源的生命周期](https://mediabunny.dev/guide/media-sources) 和 [CustomSource 源码](https://github.com/Vanilagy/mediabunny/blob/main/src/source.ts)处理旧曲取消。切歌时同步关闭旧输入和预取任务，避免已经取消的读取继续产生异步错误。

## 验证记录

| 场景 | 验证结果 |
| --- | --- |
| 自动化测试 | TypeScript 检查和 26 组 Node 测试通过。覆盖 30、60、120 Hz 下的启停收敛、快速反转、音频回跳、分段、跨天统计和 NCM 引用 |
| 主题与布局 | Edge 142 中逐套检查五个主题的桌面与触屏交互，七个主窗口尺寸，六种尺寸下的 13 种弹窗状态。另验证静音与恢复、主题菜单键盘操作、触控定位、稳定列表、静止时仍流动以及低功耗停动 |
| Windows 实测 | Windows 10 x64、WebView2 138。125% 和 175% 缩放，检查窗口控制、最大化还原和托盘。用合成歌词验证跳转后浮词实际更新。独立探针检查透明像素、窗口命中、锁定穿透、解锁、悬停控制和关闭 |
| Android 实测 | 通过签名验证，安装于 Android 16 x86_64 模拟器，系统 WebView 133。用系统触摸事件在五套主题下打开菜单、切换播放模式、调音量、返回和检查空曲库。检查 320 × 588、432 × 837 竖屏及 837 × 408 横屏内容区。添加歌曲和添加文件夹分别进入系统选择器 |
| 长录音 | 合成 90 分钟和 25 分钟 WAV、26 分 41 秒 FLAC、22 分 10 秒 MP3。执行 16 次快速切换与 15 次跳转，再分别以 8、50、100 毫秒间隔执行 24 次切换。回跳与输出正常，无未处理的读取异常，音频原文件摘要未变 |
| 打包 | HTML、外观预览、Windows EXE 和 Android APK 嵌入的播放器一致。APK 版本码 5，与 0.2.1 证书一致。Windows ZIP 与解压目录内容一致 |

[五套菜单和音量条](余韵-主题菜单与音量.png) · [播放过渡实录](余韵-播放过渡.gif) · [透明歌词](余韵-桌面歌词.png) · [Android 截图](余韵-0.2.2-Android.png)

测试资料使用项目试听曲和合成数据。Android 模拟器结果不能代表厂商真机的后台限制、整夜续航或蓝牙硬件。未在 Windows 11 上验证贴靠菜单。
