# 专辑缩略图的本机缓存

## 复用与兼容

比较了 [idb](https://github.com/jakearchibald/idb)（ISC）、[idb-keyval](https://github.com/jakearchibald/idb-keyval)（[Apache-2.0](https://github.com/jakearchibald/idb-keyval/blob/main/LICENCE)）和 [lru-cache](https://github.com/isaacs/node-lru-cache)（BlueOak-1.0.0）。三个仓库在 2026 年都有更新。后两者分别适合简单键值和进程内的最近使用淘汰。本项目已有的 idb 8.0.4 支持在同一个事务中按时间索引淘汰旧图，在 Windows WebView2 和 Android WebView 可离线使用。沿用它与内存 Map，无新依赖，许可证由原有构建脚本附带。

旧版在曲库重建和重启后需重新读音频标签或同名图片。现在先查内存和 IndexedDB，只有未命中的任务才进入最多三项的读取队列。列表和头图共享正在读取的原图。支持 [IntersectionObserver.scrollMargin](https://developer.mozilla.org/en-US/docs/Web/API/IntersectionObserver/scrollMargin) 的内核可在内层滚动区域预读，旧内核继续按可见范围加载。

## 边界

- 本机的 `reprise-covers` 按曲目摘要、同名图片版本和尺寸存储 JPEG 缩略图，不写入音频、原图、标题或路径。更新同名图片后刷新曲库生效。若覆盖图片时保留了相同修改时间，原生文件版本可能不变。浏览器临时选择的侧图和没有可靠修改时间的 Android 侧图仅保留在当次扫描的内存中。
- 内存保留最多 320 条、合计最多 10 MiB 的缩略图数据 URL。磁盘保留 144 像素小图最多 512 条、512 像素大图最多 96 条，单条分别限制在 48 KiB、256 KiB 以内。合计最多 48 MiB 编码数据，不含数据库开销。旧图按写入时间淘汰。存储不可用时仍可从曲库读取。
- 同专辑借用的图和自动生成的图不写入该曲目的磁盘缓存。用户选定的歌单封面另存，缩略图淘汰与异步返回均不会改写自选图。

## 验证

`python -X utf8 tests/cover_cache.py` 在 Edge 中模拟两个宿主的本地接口，使用合成 WAV 和 10 张同名图，令每次文件接口响应延迟 12 毫秒。同时显示首曲头图和 10 行缩略图。0.2.3 重开页面仍读 11 次同名图片。本版首开读 10 次，重开无需再读音频或图片。一次实测中，Windows 接口从 149 毫秒降至 11 毫秒，Android 接口从 133 毫秒降至 10 毫秒。计时从绑定图像到全部解码，实际设备耗时取决于文件、存储和 WebView。

另核对了两种尺寸的条数上限、图片替换、手动覆盖、缓存 JPEG 损坏后的重新读取及存储被禁用时的退化路径。`tests/albums.py` 和 `tests/scan_library.py` 校验了五种主题的专辑图、NCM、触屏操作与 512 首曲目的增量扫描。
