# Windows 0.2.6 滚动时的本地读取与退出

## 调研与复现

对照 [WebView2 非客户区规范](https://github.com/MicrosoftEdge/WebView2Feedback/blob/main/specs/IsNonClientRegionSupportEnabled.md)、[Chromium 一帧的调度](https://github.com/chromium/chromium/blob/main/docs/life_of_a_frame.md) 和 [WebView2 性能建议](https://github.com/MicrosoftDocs/edge-developer/blob/main/microsoft-edge/webview2/concepts/performance.md)。仅采样动画帧率会漏掉宿主回调和脚本操作的延迟。保留现有 Windows SDK 与 WinForms，未新增依赖、外部服务或复制样例代码。

在隔离的 WebView2 测试窗体中加入 256 首带独立封面的合成短曲、一个 WAV 和一首 233 秒的立体声 FLAC。18 秒内高频滚动约 5 秒，另有静止及低功耗对照。每约 60 毫秒发起一次 64 KiB 读取，同时检查普通消息、脚本执行、资源请求、动画和宿主定时器。上限为五个未完成的读请求。不同轮次分别使用开发中的对应构建，每轮都包含同样的探针。下表为每轮已完成探针的最大往返时间，并非平均启动时间或上限保证。

| 条件 | 64 KiB 回复 | ExecuteScriptAsync |
| --- | ---: | ---: |
| 逐块共享内存事件、全列表非拖动标志 | 11,362 ms | 11,362 ms |
| 改用共享区和普通消息确认 | 55 ms | 10,687 ms |
| 同时将非拖动标志局限于标题栏 | 61 ms | 66 ms |
| 取消 WebView2 非客户区计算，改为按手势处理 | 33 ms | 14 ms |

旧版的动画仍能以每秒约 140 至 160 帧运行，宿主读盘通常不到 1 毫秒，但共享内存通知和执行脚本会滞留。单独收窄 CSS 选择器有改善，在播放与持续逐帧滚动同时发生时仍观察到关闭回执积压。最终一轮 281 个探针均完成。以上结果来自同一台电脑、透明窗体和合成音源，不能替代真实屏幕的合成压力测试。

## 传输、手势与关闭

- [微软共享缓冲区](https://github.com/MicrosoftEdge/WebView2Feedback/blob/main/specs/SharedBuffer.md)提供可复用的内存视图。每个受信页面使用一个 8 MiB 的只读映射。宿主按原授权 ID 和字节范围读取，只允许当前请求写其对应的 1 MiB 槽，再以 [PostWebMessageAsString](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2.postwebmessageasstring) 通知页面。脚本将字节复制到自己的视图，撤销或切歌后迟到的消息失效。页面释放映射，宿主在导航和退出时释放自身句柄。尚未建立共享区、槽已占满或旧运行时不支持时，用普通消息分块传输，失败仍可以走本地资源请求。
- [Win32 标题栏示例](https://github.com/halildurmus/win32/blob/main/examples/customtitlebar.dart)和 [WM_NCLBUTTONDOWN](https://learn.microsoft.com/en-us/windows/win32/inputdev/wm-nclbuttondown) 提供了使用系统移动循环的思路。只在窗头空白位置的主指针移动达到 2 CSS 像素后请求拖动，排除输入框、导航、按钮及弹窗。宿主使用实际屏幕坐标，在 WebView 事件返回后调用系统窗口移动或右键菜单，保留系统双击最大化与还原逻辑。高对比度继续使用系统标题栏。Android 与独立网页不注册这些手势。
- 单次关闭触发普通消息，播放器暂停、记录播放位置并提交统计，再回复退出确认。宿主超时独立于脚本执行队列。新构建在逐帧滚动和静音输出的播放中，单击关闭至窗体关闭为 154 ms，进程退出为 201 ms。隔离冷启动后播放位置为 2.874331 秒，该曲听歌时长增量相同。退出前暂停状态另一次单击至窗体关闭为 12 ms。
- 通过 `node --test tests/windows-part.test.mjs` 和类型检查。隔离宿主另测 6 批共 84 个并发与取消请求，18 个成功取消，66 个完成并逐字节核对。用模拟指针分别在 11 个交互或正文位置、5 个可拖位置验证手势分发。未在这项测试中移动用户鼠标或打开系统菜单。
