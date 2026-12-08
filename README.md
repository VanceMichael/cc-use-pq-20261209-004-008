# 灯展彩排审查台

本项目为虚构的灯展提供离线彩排。不同创作小组的色彩图案打成二进制节目包，场务可在同一份场地表下核对灯组授权、时序冲突、模拟负载和局部彩排证据。项目仅进行数据运算，不连接展区、执行器或其他硬件。软限和硬限都是合成软件预算。

## 试用

在 Node.js 22.15 或更新的 22.x 中安装锁定依赖后，执行 `npm test`。执行 `npm run build && npm run demo` 可重演彩排，其中有两个创作小组、一段故意损坏的节目，以及可定位到桥区装置的峰值报告。

- `npm start -- pack SCRIPT PACK` 把 JSON 节目转换为自有位编码格式。
- `npm start -- inspect PACK` 核对文件长度、摘要、内层条目和字段，再打印解码结果。
- `npm start -- catalogue VENUE` 检查场地表并打印顺序稳定的场地资料。
- `npm start -- audit VENUE REPORT PACK...` 合成节目和预算报告。预测值超过硬限会保存完整报告并退出 2。输入无效则返回 1，既有报告继续可用。
- `npm start -- frame VENUE TICK ZONE-OR-ALL PACK...` 查彩排节拍处的颜色、节目出处和负载。
- `npm start -- evidence VENUE FROM TO PACK...` 查看半开范围内的负载峰值、涉及装置及暗场，区分主动安排的黑场和未安排的区域。
- `npm start -- extract PACK OUT TITLE FROM TO [TRACK...]` 从一个包提取范围到同场地的新节目，节拍按范围起点平移，并报告原位置。
- `npm start -- compare VENUE BEFORE-PACK... -- AFTER-PACK...` 在相同预算与装置位置下比较两套节目，列出颜色、出处及支路负载变化。

## 输入

场地 JSON 包含 `edition`、`circuits` 和 `fixtures`。每条支路包含 `id`、`soft`、`hard`。灯组包含 `id`、`zone`、`circuit`、三个渠道在满亮度时的估算值 `channels`，以及允许的创作组 `groups` 和可否叠色的 `blend`。超过预算才进入对应等级。

编辑节目时提供 `edition`、`title`、`producer`、命名的 RGB 色板 `palette` 以及 `tracks`。各轨设定灯组 `fixture`、名称 `label`、起始节拍 `start`、独占或相加模式 `mode`（`exclusive` 或 `add`）、连续的 `segments`。每段包含时长 `ticks`、色板名称 `colour` 和 0 至 63 的亮度 `level`。节拍为本项目约定的整数，时间段左闭右开。

导入用场地版本、创作组和节目名识别文件。完全相同的文件可重投，同组同名但内容不同的包报冲突。独占轨与其他轨重叠时拒绝。支持相加的灯组则先按颜色合成并限幅，再计算该灯组对支路的模拟负荷，以免在重叠区域重复计量。报告的颜色来源可用于解释预算差异。

## 编码

节目使用带摘要的外层信封，灯组轨有独立字节范围，颜色索引和时长用定宽位域表达。解码检查大小、版本、用途、声明长度、色板索引、末尾填充和总变化次数。来源摘要只证明资料一致性；授权来自独立的合成场地表。代码与演示包含可构建的本地样本。
