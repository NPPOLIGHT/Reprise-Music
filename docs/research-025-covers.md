# 长歌单滚动、封面读取和光谱动效

## 先让选中的歌曲开始播放

对比了 [p-limit](https://github.com/sindresorhus/p-limit) 和 [p-queue](https://github.com/sindresorhus/p-queue)。两个项目都是 MIT 许可，2026 年已有 npm 版本更新。前者支持限制并发和清空待办，后者还支持优先级和取消信号。对于已经启动的读取，两者都需要读取端配合停止。这里还有头图、列表和同专辑歌曲共享读取的问题，只能在最后一个使用者离开时取消。保留原来的三项并发限制，复用已有的文件接口和 [AbortController](https://developer.mozilla.org/en-US/docs/Web/API/AbortController/abort)，不用再打包通用队列或 Node 依赖。

- 离开预读范围就移除该图片的等待任务，最后一个使用它的控件退出时取消进行中的读取。原图被多个尺寸共享时单独计数。快速滚动中推迟 80 毫秒再启动新的冷读取，已命中的缩略图仍直接显示。
- 开始切歌时暂停新的封面文件读取，取消已开始的冷任务，保留仍可见的图片需求。快速连点时等所有播放请求完成或退出，再等 120 毫秒恢复。已交给系统文件接口的单次读取可能继续完成，返回的过时结果不会覆盖新图。
- Windows 先复用播放端短期缓存中的同版本封面。[原有缩略图缓存](research-024-covers.md) 的容量、版本判断和离线存储规则保持不变。所有新增逻辑在本机运行。

## 避免一拍重算整页样式

参考 [FastDom](https://github.com/wilsonpage/fastdom) 的批量读写方法和 Chromium 团队对[强制布局](https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing)、[动画属性](https://web.dev/articles/animations-and-performance)的分析。FastDom 是 MIT 许可，npm 的 1.0.12 版发布于 2024 年，适合统一安排不同模块的 DOM 读写。这里已经有共用的频谱采样和渐变时钟。额外的读写调度器仍需逐个解决变量继承和不可见控件的刷新问题，因此继续使用自带的动画帧与 [IntersectionObserver](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API)。无新增依赖，Windows WebView2 和 Android WebView 均可离线运行。

- 音量和鼓点信号只写入实际用到的星光、封面、唱片等节点。此前将它们写到 body，整个列表都要参与继承样式更新。顶部波形画布滚出视口或被主题隐藏时跳过重绘，返回后恢复。
- 光谱主题的边缘、音量条和进度条共享随节拍变速的时钟。可见时更新，暂停后以每圈 36 秒的速度继续缓慢流动。切换页面后沿用同一相位。在省电、减少动态效果或页面不可见时停止。
- 星光沿原有圆角边缘流动。生成时用 [SVG 路径](https://developer.mozilla.org/en-US/docs/Web/API/SVGGeometryElement/getPointAtLength)采样一次，浏览器动画只改变位移、旋转、缩放和透明度。保留边缘遮罩，按钮内部持续保持暗色。

## 验证范围

- `python -X utf8 tests/cover_cache.py` 在 Edge 中模拟 Windows 和 Android 两个本机接口。合成 163 行并连续滚动时，取消 3 项滚远的任务，播放抢占时再取消 3 项。两个播放请求重叠期间没有新冷读取，已缓存的图仍可显示。恢复时只读取最终视口附近的图片。两种接口首开 10 张图各读取 10 次，重开均为 0 次。另验证头图与小图共享、封面更新和手动覆盖。
- `tests/ribbon.py` 覆盖桌面与手机视口的边缘变速、内部亮度、播放与暂停、低功耗、系统减少动态效果以及长列表波形停止和恢复。`tests/albums.py` 覆盖五个主题的鼠标与触屏操作。
- 一次本机无头 Edge 对照采用 1370 × 855 视口，在三首演示歌曲后复制 160 个普通列表行，向下滚动 6600 像素并播放。用 Chromium Performance.getMetrics 在约 1.8 秒内采样，按秒折算。光谱模式下样式重算从约 773 降到 84 毫秒/秒，主线程任务从约 921 降到 240 毫秒/秒。主线程任务已经包含样式重算。该数据衡量合成页面的渲染负担，实际播放启动时间还受文件、宿主、存储和音频设备影响。移动视口和接口模拟无法替代 Android 真机测速。
