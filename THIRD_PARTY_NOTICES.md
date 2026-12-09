# 第三方组件

本项目源代码按 GNU AGPL v3 提供，完整文本见 `LICENSE`。项目未包含 TradingView 专有图表库、私有 Pine 脚本或付费指标源码。

- **KLineCharts 9.8.12** — Copyright liihuu and contributors，Apache-2.0。来源：https://github.com/klinecharts/KLineChart 。完整许可证见 `licenses/KLineCharts-Apache-2.0.txt`，上游 NOTICE 原样保留于 `licenses/KLineCharts-NOTICE.txt`。本地分发将 `process.env.NODE_ENV` 替换为 `"production"`，并在构建时应用 `scripts/patch-klinecharts.mjs`：修正快速点击丢弃第二个锚点的问题；固定锚点绘图中的双击按一次锚点处理，避免过早结束并生成无法恢复的图形。路径和折线的双击仍结束绘制，并去掉尚未点击的预览点；已保存的路径在载入时直接完成，不会重新进入绘制。非绘图状态的双击行为保留。
- **PineTS 0.11.1** — Copyright LuxAlgo，AGPL-3.0-only。来源：https://github.com/LuxAlgo/PineTS 。完整许可证见 `licenses/PineTS-AGPL-3.0.txt`。使用官方 browser ES 构建；当前本地适配器限制输入数据范围及绘图方式。上游另提供商业许可，该许可并未包含在本项目中。
- **REA / rea-agents 6.5.0** — Copyright REA contributors，MIT。来源：https://github.com/morluto/rea 。仅作为独立研究工具安装在 `tools/`，不参与终端运行。完整许可证见 `licenses/REA-MIT.txt`。
- **Acorn / acorn-walk / Astring** — MIT，PineTS 的解析与代码生成依赖。许可证原样保留于 `licenses/`。
- **品种图标** — 原有加密图标来自 cryptocurrency-icons 0.18.1（MIT）；新增品牌 SVG 来自公开的 TradingView symbol-logo CDN，用于识别对应品种。各品牌权利归其权利人，不随仓库 AGPL 许可重新授权。来源 URL、SHA-256 和获取时间见 `src/assets/logos/sources.json`，说明见同目录 `NOTICE.txt`；货币对、商品和文字备用标记为本项目编写的 SVG。

- **MCP TypeScript SDK** — `@modelcontextprotocol/server` / `core` 2.3.1，`node` 2.1.1，Apache-2.0；来源：https://github.com/modelcontextprotocol/typescript-sdk 。完整许可证保留于 `licenses/MCP-*.txt`。
- **ws 8.22.0 / Zod 4.6.7 / Hono / @hono/node-server** — MIT；许可证原样保留于 `licenses/`，作为 WebSocket 和 MCP 依赖使用。

- **TqSDK 3.10.2（可选）** — 如需国内期货账户桥，安装到未跟踪的 `.venv-tqsdk/`，版本与依赖见 `requirements-tqsdk.txt`；上游：https://github.com/shinnytech/tqsdk-python 。包内许可证原样保留于 `licenses/TqSDK-*.txt`，账户数据权限由上游账户授权决定。

第三方各自保留版权与许可证。行情为 Yahoo Finance、Binance 与新浪的外部数据，软件开源许可不授予行情再分发权。源代码可在本机项目目录直接查看；未将本终端公开部署。


## 2026-11-04 外部接入与研究工作台

- **tradesdontlie/tradingview-mcp** — MIT，Copyright (c) 2026 tradesdontlie。固定版本 `c05b8f5755ed8e64ea242de88ddbf46aa24d56a4`，来源 https://github.com/tradesdontlie/tradingview-mcp 。适配源码位于 `vendor/tradingview-desktop/`，原许可证见同目录 `LICENSE` 和 `licenses/TradingView-Desktop-MIT.txt`；本地改动记录见同目录 `CHARTBRIDGE.md`。它连接用户已安装的 Desktop，不包含 TradingView 专有图表引擎。
- **@mathieuc/tradingview 4.1.0** — package.json 声明 ISC，作者 Mathieu Colmon，来源 https://github.com/Mathieu2301/TradingView-API 。通过 npm 固定版本安装，未改写其发行包。该版本 npm 包和本次查阅的仓库提交没有独立 LICENSE 文件；作者及许可声明原样记录在 `licenses/TradingView-API-package-notice.json`。
- **chrome-remote-interface 0.34.0** — MIT，来源 https://github.com/cyrus-and/chrome-remote-interface ，原许可证见 `licenses/chrome-remote-interface-MIT.txt`。
- **Nodemailer 10.3.1** — package.json 声明 MIT-0，来源 https://github.com/nodemailer/nodemailer ，包内许可证原样保留于 `licenses/Nodemailer-LICENSE.txt`。
- **atilaahmettaner/tradingview-mcp** 和 **fabston/TradingView-Webhook-Bot** 用于参考功能与协议机制。策略模拟器、行情研究服务、通知队列与五种渠道适配器为本项目实现，未直接复制其 Python 源码。各自来源及固定提交见 `docs/four-projects-implementation-2026-11-04.md`。

测试中的 `notification-smtp-test.key/.crt` 是专用于 localhost 的公开测试夹具，不是用户凭据，也不用于应用服务。
