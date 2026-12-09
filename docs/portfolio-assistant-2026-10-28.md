# 仓位 AI 与 8791 dashboard 联动

主图右上方新增「仓位 AI」浮层，读取本机 8791 的当前账户仓位、历史账本和分析任务。持仓下拉菜单使用真实账户返回的交易对，通过原有 `selectSymbol` 跳转币安合约图。浮层保存账户选择；询问按账户、交易对和周期绑定并写入 dashboard 的持久队列，刷新后继续显示。

真实仓位价格线使用独立 `portfolioLivePrice` overlay，仅在匹配的 `BINANCE:...USDT/USDC` 合约图创建。入场线包含方向、数量、入场价和浮动盈亏，强平价独立显示；超出当前价格轴范围时不强制缩放。它们不加入 `drawingIds`，不参与绘图序列化/协作，不触发交易。回放、过期快照、无仓位或切换账户/交易对时清除。现货图允许查看同交易对合约仓位信息，但不叠加合约价线并说明基差。

`/api/portfolio-assistant/chart` 和 `/chat` 仅对本机访问开放，经现有 access 检查后转发到固定的 `127.0.0.1:8791`。不接收自定义上游 URL，不转发浏览器授权或 Cookie。远端访问保持既有账户隐私边界。仓位轮询约 5 秒；模型回答在完成后出现，两种更新速度分别呈现。

2026-10-28 验收：293 项离线测试通过，`npm run build` 通过。实际 18765 页面验证了：点击浮层、从真实持仓列表跳转 QQQUSDT、生成入场/强平 2 条只读 overlay、提问绑定交易对并写入 8791、换账户移除旧标记、刷新后问答保留、浮层可关闭；浏览器无 JavaScript 错误。图表可用性和行情/绘图结构保持原有路径。

真实 Magpie 调用返回 HTTP 403，提示 WorkBuddy 账户受限；面板明确显示并保存问题，未伪造 AI 建议。解除上游限制后 dashboard 队列退避重试。更早开户历史尚未核验完整，覆盖情况以 8791 助理页为准。

验收产物：`D:/Projects/binance_monitor/outputs/chartbridge-assistant-check.json`、`chartbridge-assistant-live.png`。备份：`D:/Projects/binance_monitor/backups/ai-assistant-20261028-151822/chartbridge/`，数据库在线备份在同目录 `pre-deploy/chartbridge/`。
