# RC19 栏目、侧栏与循环编辑器手势

## 调研

- [Swiper](https://github.com/nolimits4web/swiper) 提供方向锁、滑动距离和短滑切换，[触发距离讨论](https://github.com/nolimits4web/swiper/issues/7948) 展示了不同屏幕尺寸带来的差异。余韵的列表、搜索、封面缓存和批量选择共用一套节点，逐项创建滑动页会带来重复渲染。
- [Material UI 的 SwipeableDrawer](https://github.com/mui/material-ui/blob/master/docs/data/material/components/drawers/drawers.md) 支持双向抽屉。[速度与动画的讨论](https://github.com/mui/material-ui/issues/16759) 和[被动事件问题](https://github.com/mui/material-ui/issues/37814) 提醒实现时需要区分拖动过程、释放时速度和浏览器是否允许取消滚动。
- [Vaul 实现](https://github.com/emilkowalski/vaul/blob/main/src/index.tsx) 在拖动前检查内容滚动位置并区分方向。[仓库](https://github.com/emilkowalski/vaul) 已声明暂时停止维护。

三者均为 MIT 许可。Swiper、Material UI 有独立发行渠道，后两种抽屉方案依赖 React。项目在 Android WebView 和 Windows WebView2 共用离线页面，因此继续复用现有 HTML dialog、Pointer Events、CSS 过渡和界面状态，新增共享的横向拖动判断。未复制第三方实现，未增加运行时依赖或联网请求。

## 本版行为

- 在宽 390 CSS 像素的屏幕上，原先横向慢拖约需 70 像素，现约 45 像素。快速短滑可从 28 像素触发。方向明确时在 7 像素起锁定，给纵向惯性滚动、缩放、系统边缘、歌单条和长按批量选择留出操作空间。顶部搜索和栏目不移动。
- 手机左右临时侧栏可以向各自的屏幕边缘拖动，遮罩随距离淡出。短拖、反向、系统取消会回弹。保留原来的焦点、返回键和列表滚动位置。桌面端两侧栏的宽度预留与面板进退一起过渡。收起期间保留右侧内容到退出完成，避免空栏闪烁。
- 循环编辑器在两端均由底部进出。手机可从标题、顶部或歌曲摘要向下拖动取消，沿用取消按钮的试听恢复逻辑。波形、方案、输入与横屏精调区域不接管下拉。播放队列沿宽屏右侧或窄屏底部移动，其他居中工具面板使用短距离淡入淡出。保留减少动效、低功耗与关闭律动的设置。

## 本地验证

分别在隔离的 Edge 页面使用真实触控事件模拟和离线测试音频，运行 `home_swipe.py`、`bottom_sheets.py`、`rail_swipe.py`、`rail_detail.py`、`rail_stability.py`、`sidebars.py`、`mobile_gestures.py`、`mobile_navigation.py`、`sweep_playlists.py`、`detail_motion.py` 和 `editor_review.py`。11 组测试通过。测试包括五套主题、连续斜滑、反向回弹、拖动中断、PC 进退时间轴、队列、循环页取消和跨歌快速重开。

实测在批量选择时保留浏览器默认手势，可防止退出后第一次点按被 Chromium 吞掉。快速切歌测试还发现上一首的短 WAV 输出转换可能先于下一首进入测试拦截器，现按待测文件长度阻塞指定解码，继续验证等待中不能打开旧歌曲的循环编辑器。以上结果来自 Edge，仍需在具体 Android 机型验证系统侧滑边缘和实际刷新率。
