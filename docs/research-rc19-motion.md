# RC19　进度条与唱片律动

## 参考与取舍

- [audioMotion-analyzer](https://github.com/hvianna/audioMotion-analyzer) 4.5.4 提供 [径向频谱、平滑及峰值](https://github.com/hvianna/audioMotion-analyzer/blob/master/README.md) 等可选功能。它是维护中的浏览器分析器，支持离线运行，许可为 AGPL-3.0-or-later。余韵在 Android 原生通路中读取已提交的 PCM，在桌面上复用 Web Audio 分析器，已有两端共用的频段和节电调度。引入它还需接入原生 PCM 并协调新的绘制循环。本次仅参考其响应思路，复用原有分析器和绘制路径。
- [Plyr 的滑块样式](https://github.com/sampotts/plyr/blob/master/src/sass/components/sliders.scss) 3.8.4（MIT）保留原生 range 交互，分开处理 WebKit 和 Firefox 的绘制差异。其通用样式未包括中心标记与圆形底色不同步的修复。沿用现有两端的 input 和滑块命中范围，使用同一张内嵌 SVG 绘制白色圆和 ∞，不再让两者各自对齐到物理像素。主页面的手机迷你进度条继续使用实心圆，播放详情进度条和边宽预览共用新标记。
- 未复制第三方实现或添加运行时依赖。原有的表面滚动、键盘调节和拖动控制保留。

## 调整

- 保留 2048 点 FFT 和原有 48 个频带。每带跟踪局部能量基线，识别在持续强低音中出现的新起音。较轻的高频参与较少，长时间离开前台后重新初始化基线。
- 星图的速度包络加快响应与回落，共用时钟可提前处理明显的起音。合成器继续插值，最快半圈每秒。两个预绘星图、可见区域观察、Android 静息 15 Hz、后台与节电停绘的机制均保持。
- 光谱、云白的频谱可绘直径从封面直径的 124% 提高到 138%、132%，保持位图分辨率和辐条数量。频段上升时临时增加长度，亮峰前保留余量。唱片店保留偏置封套，夜航扩大可动柱高，素线以平滑方式限制波形在手机边缘的最大外扩。
- 不更改音频采样、音量、播放调度和循环选点。

## 回归

Windows Edge 无头浏览器，比较本机 RC18 包和 RC19 变更页面。使用合成信号与项目内测试素材，未读取用户的音乐库。

| 检查 | RC18 | RC19 |
| --- | ---: | ---: |
| 390 CSS 像素宽屏，持续低音上叠加 135 ms 新起音，星图速度相对静息 | 7–8 倍，起音变化不明显 | 7 倍升到 13–14 倍 |
| 同一输入，最长辐条起音前后（CSS 像素） | 23.7 → 25.3 | 32.3 → 42.7 |
| 2.75 倍设备像素比，图标相对圆心水平变化跨度（物理像素） | 3.00 | 0.26 |
| 2 倍设备像素比，同上 | 2.00 | 0.00 |
| 1.25 倍设备像素比，同上 | 1.71 | 0.53 |
| 1 倍设备像素比，同上 | 1.00 | 0.00 |

图标测试在原生滑块的 20 个相邻位置取样，以浅色轮廓中点与紫色像素加权中心之差估算。分数缩放下仍有抗锯齿误差。静息 Android 模拟时钟约 15.3 Hz，长列表变化未触发额外边框扫描。没有实测物理手机帧率与耗电。

回归命令（以当前打包页面替换路径参数）

```text
node --test tests/flow.test.mjs
python -X utf8 -B tests/beat_motion.py build/candidate/Reprise.html
python -X utf8 -B tests/rc_motion.py build/candidate/Reprise.html
python -X utf8 -B tests/android_rim_clock.py build/candidate/Reprise.html
python -X utf8 -B tests/ribbon.py build/candidate/Reprise.html
python -X utf8 -B tests/rim_motion.py build/candidate/Reprise.html
```
