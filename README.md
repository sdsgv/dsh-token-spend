# @local/dsh-token-spend

用于 DSH 的本机 Token 消耗统计插件：在会话顶栏显示累计用量和估算费用，并提供模型、日/周/月、会话和预算视图。

## 功能

- Host 监听 `llm/stream` 的 `usage` chunk，按北京时区高峰/空闲时段累计输入未命中、缓存命中、缓存写入、输出和调用次数。
- 按 `provider/model` 汇总模型用量；保留会话累计、最近调用和最多 730 天的日归档。
- 日、周、月报表从日归档计算，周一作为周起点，周期均按 `Asia/Shanghai` 日历日计算。
- 浏览器面板支持模型明细、价格档、自定义峰谷单价、日/月预算阈值提醒、会话用量、标题栏拖动和右下角调整大小。
- 账本持久化到 `<DSH_HOME>/token-spend/ledger.json`；支持 v5/v6 迁移，旧账本的完整调用历史用于重建日归档，最近调用明细仍最多保留 10,000 条。
- 适配器没有上报 `usage` 的调用不会计入；历史 session projection 只作为独立历史累计展示。

## 文件

- `index.js`：Host 统计、迁移、持久化和 `/dsh-token-spend/stats`、`/dsh-token-spend/reset` 路由。
- `client.js`：浏览器端顶栏徽标和统计面板。
- `cordis.patch.yml`：将 bundle 插入 DSH profile。
- `tests/host.test.mjs`：Host 回归测试。
- `docs/DETAIL.md`：计数、定价、持久化和已知限制的详细说明。

## 安装

在 DSH **Plugins > Add plugin** 添加目录 `E:\deepseek工作区\dsh-token-spend`，或使用插件管理器安装该本地目录。加载后刷新 DSH Web UI。

## 验证

在插件目录运行：

```powershell
node --check index.js
node --check client.js
node --test tests/host.test.mjs
```

## 价格说明

内置价格档来自 DeepSeek API 价格页，单位为元/百万 tokens，可在面板中编辑。费用始终是基于适配器上报用量的估算：缓存命中使用命中价，输入未命中和缓存写入使用输入价，输出使用输出价；节假日规则没有单独建模。未知模型使用当前选定价格档估算。

价格、预算和面板位置/尺寸保存在浏览器 `localStorage`，不同浏览器配置文件彼此独立。清零只有在新账本成功写入后才提交；现有损坏或未知版本的账本会保留原文件并返回错误状态，热替换后也不会被覆盖。

## 当前验证范围

`tests/host.test.mjs` 覆盖去重、明细上限后的周期统计、v5/v6 迁移、北京周边界、清零与重启、损坏账本保护、写盘失败重试、原型同名键、损坏账本热替换等 11 个场景。面板的视觉呈现、拖动缩放手感和「当前会话」是否由宿主注入 `sessionId`，仍需在运行中的 DSH 页面上确认。

