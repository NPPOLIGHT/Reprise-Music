# 0.2.6 封面与音频分开读取

## 复现

在独立 Edge 页面中使用项目试听曲生成短 MP3、FLAC、WAV 和 NCM 样本。让同名图片请求保持未完成，或阻塞与 NCM 外层图像区域相交的所有字节请求。修改前，7 组无完整索引的样本都在图片放行前停在加载阶段。

原因有两处。播放路径只对已有完整索引的部分格式延迟读取标签。其他条目会等待外部封面。另一个等待发生在 NCM 音频解析之前，Windows 先预读物理文件开头的 1 MiB，可能跨入相邻的图片区域。

## 调研与处理

- [music-metadata](https://github.com/Borewit/music-metadata) 的 [FLAC 解析器](https://github.com/Borewit/music-metadata/blob/master/lib/flac/FlacParser.ts) 支持跳过图片。检查本地 13.6.1（MIT）源码，FLAC 可跳过图片块，ID3v2 可跳过 APIC 图片解析。继续复用现有组件，分开请求歌词、增益、文件接点等标签和图片，保留末尾标签扫描。取消图片任务不影响音频和接点。
- [Mediabunny 的 FLAC 解封装器](https://github.com/Vanilagy/mediabunny/blob/main/src/flac/flac-demuxer.ts) 按给定数据源定位音频。沿用当前 1.66.8（MPL-2.0）的分段解码和 Web Audio 输出。参考 [Howler 的音频加载流程](https://github.com/goldfire/howler.js/blob/master/src/howler.core.js)，以可用音频决定播放就绪。额外引入一套播放库无法修复应用层提前等待图片的问题，也会重复现有分段控制。两端均可离线运行，无新增依赖。
- 播放 NCM 时按已校验的头部长度定位音频，先跳过图片槽，再对内层音频预读。图片长度异常且图片槽有效时，忽略图片并检查真实音频起点。保留原文件摘要、授权检查和音频格式校验。损坏的音频头仍会报错。
- 没有完整索引时也先返回可播放音源。补充标签和封面分成两项独立任务，分别设置 2.5 秒和 6 秒的等待上限。切歌时取消旧请求，忽略超时后的结果。自动接点只等补充标签。标准音频文件中的内嵌标签字节仍可能由解码器随文件读取，无需等待单独的图片解析或显示。

## 验证

执行 `python -X utf8 tests/cover_independent_playback.py`。脚本使用 Playwright、Edge 和 soundfile，将项目试听曲在内存中封装，模拟已授权的本地分块请求。无需用户曲库或网络。

10 组测试通过，包含无完整索引、封面阻塞、图片请求失败、图片提供方忽略取消直到超时、异常图片长度和切歌丢弃迟到的图片。测试在图片放行前通过 Web Audio 分析器检测到实际非零样本。短曲还检查自动回退能够独立完成。48 秒 NCM FLAC 使用 2 MiB 的独立图片槽，保持封面请求阻塞，分段播放时钟仍越过 4.3 秒并持续输出非零样本。该测试验证解码和音频图输出，未测量物理扬声器或 Android 实机。
