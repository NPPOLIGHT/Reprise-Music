# 窄屏交互和重复封面的回归检查

## 范围与参考

- 查看了 [axe-core 的目标尺寸检查](https://github.com/dequelabs/axe-core/blob/develop/lib/rules/target-size.json) 和 [W3C 对触摸目标尺寸的说明](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)。axe-core 使用 MPL-2.0，npm 4.14.1 发布于 2026 年 11 月。此次用 24 CSS 像素作为检查基准。直接复用项目已有的 Playwright 触摸操作，验证进度值真的改变，也检查旁边的时间输入是否仍可完整显示。没有添加运行时依赖或做整站无障碍合规判定。
- 参考 [vanilla-lazyload](https://github.com/verlok/vanilla-lazyload) 的图片错误处理。其 npm 19.1.3 发布于 2024 年，许可为 MIT。这里的失效图片可能在同一个 IndexedDB 键下同时服务多处控件。继续使用原有的按键合并、可见范围和播放优先调度，避免多个控件各自重新打开原文件。
- 调研 [Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API) 后检查现有暂停和恢复逻辑。保留原有实现。改动使用两端 WebView 的 HTML、CSS 和本地缓存能力，可离线使用。

## 复现与修复

1. 在 IndexedDB 写入开头正常但无法解码的 144 像素 JPEG，同时显示同一首歌的两张缩略图。旧逻辑由第一个图片错误事件移除缓存，第二个事件因找不到缓存而直接返回。最终两张图实际宽度分别为 144 和 0。现在只扣除一次缓存占用，每个仍可见的控件都加入同一修复任务。两张图都恢复到 144 像素，利用已有 512 像素缓存时不再读取音乐文件。
2. 在 320 × 640 视口中，五套主题收起时的进度条命中高度均为 15 像素，歌词入口约 21 像素，循环微调按钮宽 22 像素。进度条和歌词入口的命中高度现在至少 24 像素，微调按钮宽 26 像素。进度条可见轨道仍沿用主题原有粗细。

## 验证

- `tests/cover_cache.py` 在 Windows 与 Android 模拟来源下通过双图修复、无多余读取，以及滚动、切歌、页缓冲和缓存过期检查。
- `tests/narrow_controls.py` 和 `tests/ribbon.py` 在打包页面通过。覆盖五套主题的 320 像素触屏操作、播放展开、循环微调、页面可见性信号、低功耗模式和长列表离屏波形停绘与恢复。
- 检查环境为无头 Edge，使用内置演示曲和合成图片。模拟可见性和移动视口不能代替真机后台续航测试。
