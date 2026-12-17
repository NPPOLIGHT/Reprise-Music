# 0.2.1 · 顶栏和星空灯带

2026-12-17。本版在 0.2.0 的播放和曲库功能上更新界面。[构建及测试方法](build.md) · [上一版验证记录](verification-0.2.0.md)

## 技术选型

### Windows 标题栏

调研了 [WinUI 的自定义标题栏设计](https://github.com/microsoft/microsoft-ui-xaml/blob/main/docs/design-notes/customtitlebar.md)、[Win32 自绘窗口框架](https://learn.microsoft.com/en-us/windows/win32/dwm/customframe)、[WebView2 的非客户区支持](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2settings.isnonclientregionsupportenabled)和 [WinForms 的窗口尺寸恢复逻辑](https://github.com/dotnet/winforms/blob/main/src/System.Windows.Forms/System/Windows/Forms/Form.cs)。保留现有 WinForms 和 WebView2 宿主，未迁移 UI 框架。

- 标准可缩放窗口保留系统菜单和任务栏曲名。WebView2 启用原生拖动区域，顶栏的空白与标志区域支持拖动和双击。搜索框、窗口操作与播放器按钮明确排除在拖动区域之外。五套主题共用窗口操作区。
- WinForms 处理边沿缩放、工作区和 DPI 变化。还原时沿用系统记录的实际窗口尺寸，避免重复叠加已移除的系统标题栏高度。
- 系统高对比度模式或不支持该功能的旧 WebView2 使用原生标题栏。网页版和 Android 不添加 Windows 窗口按钮。

### 星空灯带

参考 [Sparticles](https://github.com/simeydotme/sparticles)、[Star Window](https://github.com/stosoroc/Star-Window)、[CSS 光带边缘示例](https://github.com/hiftikha/custom-beam-border) 和 [多层遮罩](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Masking/Multiple_masks)。保留项目的声谱分析器、原生范围输入和圆角遮罩，不引入第三方粒子运行时。

- 两层小尺寸、可重复拼接的透明纹理由 Canvas 在本机生成一次，彩色环带和星尘共享音乐时钟。沿边星芒按按钮形状计算运动路径，中心保持暗色。
- 播放进度与宽度预览沿用原生滑块，保留触屏与键盘操作。默认宽度为 3 像素，可在 1 至 5 像素间按半像素调整。低功耗和系统减少动态效果设置均可抑制动画。
- 将待机动画限制在灯带控件上。浏览器内的 512 首合成测试曲原样刷新时，在同一台测试机上从初版方案的约 1.8 秒降到约 0.4 秒，完整摘要重算数为 0。此数据只用于对比两种实现。

## 本次验证

| 范围 | 结果 |
| --- | --- |
| Windows 10 x64 与 WebView2 138 | 实际运行 EXE，在 175% 与 125% 缩放的两个显示器上检查窗口。标准红色标题栏与红边消失。空白区识别为标题栏，搜索和按钮保持可点击。边角八个方向可缩放。反复最大化、双击还原、从托盘恢复及系统最小化后恢复均核对了位置和尺寸 |
| Edge 142 与手机尺寸模拟 | 桌面与触屏两种视图均验证灯带调节、保存、亮度读数、进度定位、暂停、低功耗、系统减少动效及可选的偏好迁移。用像素差分检查边缘有变化且按钮内部样本稳定。五套主题在七种视口及另外六种视口的十三个面板状态下复测 |
| 音频与数据 | 类型检查通过，23 组 Node 测试通过。10 组原循环及 16 组有限与分段 PCM 对照通过，另测 7,923,600 个非整块边界采样。验证长文件切歌与回跳、LRC、内嵌歌词、ReplayGain、冲突合并、统计隐私和定时停止后恢复 |
| 分发包 | Windows ZIP 与解压目录内容一致，Windows、APK 和离线页面的播放器相同。APK 包名不变，版本码由 3 增至 4，v2、v3 签名验证通过，与 0.2.0 测试包证书一致。检查了项目与依赖的许可声明 |

本版没有在实体 Android 手机或 Windows 11 上实测。Windows 11 的悬停贴靠布局、厂商后台限制、整夜耗电、蓝牙耳机和实体车机仍需在对应硬件上验证。主观听感取决于录音和所选乐句。可先用「原曲对比」「试听衔接」或「盲听」选择适合的接点。
