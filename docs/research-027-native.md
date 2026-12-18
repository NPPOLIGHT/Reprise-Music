# Windows 和 Android 播放控制检查

## 参考和取舍

- 参考仍在维护的 AndroidX Media3 [MediaSessionService](https://github.com/androidx/media/blob/release/libraries/session/src/main/java/androidx/media3/session/MediaSessionService.java)（Apache-2.0）与[来电失焦及前台服务讨论](https://github.com/androidx/media/issues/1928)。Media3 的服务生命周期适用于 Android，自带播放器并不能直接接管本项目跨平台的 Web Audio 采样调度。沿用已有 MediaSession、AudioFocusRequest 和本机消息通道，无需另建播放器、额外权限或网络服务，未复制上游代码。
- 核对[音频焦点](https://developer.android.com/media/optimize/audio-focus)、[前台服务启动](https://developer.android.com/develop/background-work/services/fgs/launch)和[媒体通知生命周期](https://developer.android.com/media/media3/session/background-playback)。目标 Android 15 及以上的应用申请音频焦点时需要位于前台或运行前台服务。临时失焦后立即降级服务会使后台恢复受到限制。
- Windows 沿用[已验证的 WebView2 消息通道](research-026-bridge.md)。本次复核托盘、媒体键、窗口关闭确认和读取路径，加载中取消播放由共用页面的暂停逻辑处理。

## 行为修正

原实现收到第二次短暂失焦时，第一次暂停的回执可能已将播放状态改为暂停，导致恢复意图被覆盖。相反，在焦点迅速恢复的场景中，迟到的暂停回执会放弃刚恢复的焦点。

- 单独保留临时中断与恢复中的状态。中断时维持可见的媒体前台服务，参照 Media3 的暂停宽限期，最长十分钟。常规暂停仍退出前台，保留两分钟恢复窗口。系统拒绝前台服务时暂停并给出提示。
- 永久失焦、切换共存、用户明确暂停或拔出耳机后取消自动恢复。临时中断期间手动重新播放需重新申请焦点。恢复时已到定时截止点则交给定时器检查。
- Android 通知、媒体控制和系统拒绝命令走同一暂停或停止入口，覆盖仍在切歌及等待音频启动的阶段。停止命令同时重置位置。

## 验证范围

用 Android 36 的 android.jar 及临时资源 ID 占位类进行所有 Java 源文件的编译检查，另运行 TypeScript 类型检查。独立 JVM 回归覆盖重复失焦、回执延迟、重复恢复、用户取消、共存、永久失焦、定时到期和手动重新播放。以下命令可在 JDK 17 环境重跑。

```text
javac --release 8 -d build/focus-check platform/android/PlaybackFocus.java tests/PlaybackFocusTest.java
java -cp build/focus-check local.reprise.player.PlaybackFocusTest
```

这轮未连接手机。JVM 回归验证事件顺序和状态决策，未覆盖厂商后台限制、实际通话、蓝牙切换或真实通知和音频输出。
