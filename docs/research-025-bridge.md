# Windows 0.2.5 本地分块读取

## 现有方案与选择

- [WebView2 本地资源讨论](https://github.com/MicrosoftEdge/WebView2Feedback/issues/2381) 和 [本地内容加载说明](https://github.com/MicrosoftDocs/edge-developer/blob/main/microsoft-edge/webview2/concepts/working-with-local-content.md) 提到，拦截请求的事件需要经过宿主 UI 线程。余韵原来把每一块音频包装成 `WebResourceRequested` 响应。把整个本地目录映射给网页会扩大读取范围，也不适合可撤销的单曲授权。
- 采用 [WebView2 SharedBuffer](https://github.com/MicrosoftEdge/WebView2Feedback/blob/main/specs/SharedBuffer.md) 和 [微软一次性只读传输示例](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2.postsharedbuffertoscript)。沿用 Windows 打包固定的 WebView2 SDK 与原许可证和通知，不复制示例代码，不增加运行时依赖。实际接口由本机运行时探测，保留原读取路径。Android 的 SAF 和网页本地文件读取不变。
- 发送端仅接受余韵主页面、已登记的 64 位十六进制 ID 和有效偏移/长度。每块最多 1 MiB，最多 24 个共享请求在途。导航后不投递旧结果。原生端发送后释放共享对象，脚本复制成独立的可写字节数组并立即释放共享视图，避免 NCM 解码写入只读区。切歌时取消等待，迟到的视图仍释放。接口不可用、响应不完整或超时可回到 `/part`，不在磁盘生成音频副本。

## 测量

隔离的 WebView2 使用项目同一套 Windows 读取代码，在同一进程中各读 13 轮合成数据。计时从脚本发起到获得可写字节，三路并发按整批完成计。

| 每轮 | 原请求中位 | 只读共享内存中位 |
| --- | ---: | ---: |
| 64 KiB × 1 | 3.2 ms | 0.8 ms |
| 1 MiB × 1 | 8.1 ms | 1.2 ms |
| 1 MiB × 3 | 16.3 ms | 2.1 ms |

原请求从分派到文件读取完毕并回到宿主线程的中位约 0.54 ms。短测没有出现恒定 100 ms 的原生读盘间隔，页面负载和消息调度也会影响整体等待。只测分块时间无法推断完整编辑器就绪时间。

另在透明测试窗体运行开发中的播放器，以同一份 233 秒、44.1 kHz 合成 FLAC 音频、不同文件备注和 170 首带图测试短曲做首次加载对照。快速滚动十次后，点歌至首次安排音源播放从 188 ms 降至 121 ms。该阶段的完整分析与编辑器打开合计仍约 2.2 秒。这个样例没有计入真实桌面窗口的完整图形合成成本，也没有测量音箱实际出声。

原生探针逐字节比对了非零偏移的 1 MiB 结果，检查未知 ID、超长块、取消后重读。另运行 `node --test tests/windows-part.test.mjs` 验证乱序回复、迟到释放、只读副本、错误与旧路径回退。
