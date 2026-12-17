# 本地专辑与 NCM 播放调研

## 设计

- 用唱片封面作为列表里找歌的线索。专辑页沿用五种外观的底色、排版、留白和播放栏，原封面保留自己的颜色。
- 封面旁先读专辑名和表演者，再看年代、本地曲数和时长。下方按碟号与音轨号列曲，主要操作是播放全部。返回时保留原列表的位置。
- 封面在临近屏幕时淡入，鼠标移入时给出打开专辑的提示，进入专辑时标题和大图一起过渡。低功耗和减少动态效果时关闭装饰动效。

## 播放

[foo_input_ncm](https://github.com/pnck/foo_input_ncm)（Apache-2.0，2025 年仍有提交）验证了把 NCM 视为音频输入源的方向。[Ame Player](https://github.com/Akiyama-25/Ame-Player)（GPL-3.0，2026 年仍在开发）用 Kotlin 与 Media3 支持 Android 流式播放。两者分别依赖 foobar2000 和 Android 原生框架，只参考功能边界，未移植实现。也比较了 [ncmdump](https://github.com/taurusxin/ncmdump)（MIT，C++）及 [node-ncm-convertor](https://github.com/LengineerC/node-ncm-convertor)（仓库为 MIT，依赖 Node 文件系统），二者主要用于输出文件。余韵只需要读取本地音频。

实测使用 [ncmdump-js 0.0.3](https://www.npmjs.com/package/ncmdump-js)（MIT，2026 年 7 月发布）。检查了 npm 包、类型声明、依赖及许可证。整文件 API 可用，但会复制音频，部分高层入口还可联网补封面。产品只使用底层函数，交给已有的 [Mediabunny 自定义数据源](https://github.com/Vanilagy/mediabunny/blob/main/src/source.ts) 和 Web Audio。容器头、内嵌图片与实际音频按需读取。原始文件的摘要继续用于歌单和个人设置。禁止把选中的音频、封面、文件名或摘要用作发布素材。请仅播放有权在第三方播放器中使用的本地文件。

## 专辑和缩略图

参照 [Auxio 的标签优先级](https://github.com/OxygenCobalt/Auxio/wiki/Supported-Metadata)（GPL-3.0）和 [Lokal](https://github.com/lokal-music/desktop)（MIT）的本地曲库体验。两者均有活跃的曲库开发，原有 Kotlin 或 Electron 组件无法同时用于本项目两个 WebView，仅参考交互和字段。复用现有 [music-metadata](https://github.com/Borewit/music-metadata)（MIT）读取专辑、专辑艺人、合集、年份、碟号、曲序和正面图。需要兼容多歌手合辑、同名不同专辑以及仅存单曲的曲库。

用 [IntersectionObserver](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API) 控制读取范围，用 [createImageBitmap](https://developer.mozilla.org/en-US/docs/Web/API/Window/createImageBitmap) 缩小图片。两个内核均原生支持，不需要新增图片加载库。封面来自本地文件和同一专辑的其他曲目。

核对了 [mpv 的封面优先级讨论](https://github.com/mpv-player/mpv/issues/8539) 和 [Android 文件夹授权](https://developer.android.com/training/data-storage/shared/documents-files)。同名图片只匹配同目录曲目，避免一个下载目录里几十张不同专辑共用 folder.jpg。单曲授权不推断相邻文件的读取权限。对比 [163marker](https://github.com/nondanee/163marker)（MIT）的标签约定，使用 ncmdump-js 读取已有文件中的发布编号。同一发行的不同演唱者和文件格式可合并。没有可靠发行编号时按专辑名、专辑艺人或曲目艺人匹配。RIFF INFO 的旧标签仅在有连续高字节、严格解码成功且含明显中日文时尝试用 [TextDecoder](https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder/encoding) 恢复显示。

## 循环和定位

- 复查 [PyMusicLooper](https://github.com/arkrow/PyMusicLooper)（MIT）对候选的比较、[Seamless Loop Music](https://github.com/CPUrising/seamless-loop-music)（MIT）的前后对齐和 [BGM-loop-detector](https://github.com/Lucky-Ep/BGM-loop-detector) 的起音比较。后者仅作思路对照。三者依赖 Python 或桌面端运行时，继续复用 Pleco-Xa、现有 Worker 和原生采样网格校验。回听时发现，候选波形非常相似也可能正处于渐弱段。现在先比对连续音色与起音，再沿同一周期寻找 A 与 B 前后响度更接近的位置。对只有一记鼓点、整段明显减弱或静音的候选保留拒绝条件。
- 参考 [音频调度时钟](https://web.dev/articles/audio-scheduling) 和 [Web Audio 节拍器示例](https://github.com/cwilso/metronome)。分段歌曲在现有播放时钟上接纳尚未排入播放队列的循环点，已经排入的声音不会重新启动。保留手动循环优先级。长现场录音维持首尾采样上限。缓存按内容摘要、解码参数和算法版本区分。
- 在 96 kHz 输出设备上实测，44.1 kHz 文件若一开始就按输出采样率展开，会更早触发分段模式。以 [OfflineAudioContext](https://developer.mozilla.org/en-US/docs/Web/API/OfflineAudioContext/OfflineAudioContext) 按较低的原采样率解码常规桌面曲目，最终交给音频图重采样。原生容器跨进程读取时，Mediabunny 使用适用于高延迟读取的预取策略。Windows 批次最多三块，每块最多 1 MiB。这个策略名为 network，实际来源只有内置的本机文件接口。
- 文件交换沿用余韵的 SHA-256 与相对路径。比较了 [Android Playlist Exporter](https://github.com/AliEtemadfard/android-playlist-exporter) 的可移植歌单做法。已有 JSON 与 M3U8 各自解决方案迁移和通用播放列表交换，继续使用，无需额外账号或同步后端。
- 新增依赖连同 aes-js、browser-id3-writer 的许可声明由打包器从锁文件对应包中读取。播放器不调用导出、标签改写或在线补图 API。测试结果见[版本核验](verification-0.2.3.md)。
