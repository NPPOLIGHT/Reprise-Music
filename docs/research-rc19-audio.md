# 1.0.0 的音量均衡、播放设备与后台衔接

## 只调整明显偏响的曲目

[loudgain](https://github.com/Moonbase59/loudgain) 的 ReplayGain 实现将整曲响度测量与播放增益分开。它是面向桌面命令行的工具，采用[两条款许可](https://github.com/Moonbase59/loudgain/blob/master/COPYING)，可改写文件标签。余韵继续使用现有的本地响度测量和缓存，两端复用同一套增益计算，不引入外部程序，不改文件。

- 音量均衡默认关闭。启用后，至少有 7 首有效测量时，以已缓存歌曲响度的中位数为参考，每首只计一次。样本不足时暂用 −10 LUFS。不会为估算参考值扫描全库。
- 只有整曲响度 **超过参考值 3 LU** 时，才把它降到参考值。例如参考值为 −10 LUFS，−8 LUFS 的歌保持原幅，−6 LUFS 的歌整首降低 4 dB。只出现几个强鼓点不会单独触发调低。
- 每个声道的所有采样乘同一个系数 `10 ** ((参考响度 - 曲目响度) / 20)`。这一步保持录音中的相对电平差，最终听感还受播放设备、系统处理和听音环境影响。
- 新测量在播放中完成时，变化等到下次起播再应用。缓存不可用、测量失败和静音输入均保持原幅。手动均衡器按设备单独保存。

## 设备与后台

[Wavelet](https://github.com/Pittvandewitt/Wavelet/blob/master/docs/Troubleshooting.md) 的故障说明展示了系统会话、输出路径与厂商限制对音频应用的影响。这里沿用 Windows 的系统输出和可选音频接收设备、Android 的路由通知及本机配置。「移除此设备」仅清除余韵记录及其均衡器。使用中的设备、内置扬声器和系统默认输出不能移除。重新接入时可以再次保存。

参考 [Media3 会话服务示例](https://github.com/androidx/media/blob/release/demos/session_service/src/main/java/androidx/media3/demo/session/DemoPlaybackService.kt)、[后台播放](https://developer.android.com/media/media3/session/background-playback)和[音频焦点](https://developer.android.com/media/optimize/audio-focus)。Media3 的会话与播放服务适用于 Android，余韵已有独立的媒体会话、原生 PCM 通路和跨端循环时钟。保留原有调度，不增加播放器依赖。

Android 收到播放意图后即通知媒体服务进入准备阶段，在首次异步读取之前完成交接。准备状态有超时，取消、加载结束和失败会释放预留。切歌时避免因前曲短暂暂停而立即撤下前台服务。封面回传不能重置播放时钟或重新申请焦点。系统强停、厂商省电策略或其他应用请求焦点仍可能中断输出。

## 验证范围

- `tests/normalization.py`、`tests/gain_transition.py` 和 `tests/prepare_output.py` 检查软件输出、缓存、换曲、取消、设备配置删除与重连。输出比较在浏览器和模拟端口进行，不代表耳机或扬声器在空气中的实际声压。
- RC19 实机短测中，两次点歌后立即返回桌面，一次立即锁屏，三次均观察到音频输出帧持续增加，采样时未见欠载。锁屏一轮约 18 秒。短测不能证明长时间后台绝不中断。
- `tests/desktop_precision.py` 和 `tests/mobile_precision.py` 分别覆盖鼠标键盘和触屏。Windows 的「精细调节」与 Android 的「横屏精调」共用草稿、附近推荐和试听逻辑，见[接点推荐记录](research-rc19-precision.md)。
