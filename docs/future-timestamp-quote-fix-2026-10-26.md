# 自选与指标失真修复：未来时间戳报价隔离

日期：2026-10-26。接续用户报告「自选表价格卡死、图表最新价与自选对不上、RSI/MACD 疑似失真不同步」。

## 现象与证据

- 截图里 HYPE 永续：图表最新价 77.17（实时推送），自选表却停在 76.21（冻结）。
- `/api/feed-status` 实测：`binance-perp` 轮询报价 ageMs 达 25s–48s（标称 1 秒节奏），fapi 镜像时好时坏；服务进程内直接 `fetch('https://www.binance.com/fapi/v1/...')` 复现 `FETCH FAIL`。
- 磁盘缓存 `data/candles/series/BINANCE_HYPEUSDT/1d/meta.json` 中毒实物：`price 76.213, change null, timestamp 1793059199999`（当日 UTC 日线收盘时刻，比当前时间晚约 14 小时）。

## 根因链

1. **毒源**：`server/binance-perp.mjs` 的 `fetchBinPerpCandles` 在 fapi 24 小时报价端点失败时，兜底报价直接用「形成中日线 K 线的 closeTime」当报价时间戳——该时间在当天收盘时刻，最远可领先现时约 14 小时（美股永续尤其常见，日线/4h 周期）。
2. **中毒**：`server/history-store.mjs` 的 `newestQuote` 用「谁时间戳新谁赢」合并，未来时间戳必然胜出，毒报价被写进磁盘缓存并长期驻留。
3. **冻结**：客户端所有「谁新用谁」比较（`applyLiveEvent`、`refreshWatchlist`、`loadSymbol`→`quotes`）都被这个未来时间戳压住：实时推送 77.17 永远赢不了 76.21。自选表冻结、最后一根 K 线不刷新；RSI/MACD 从 K 线收盘价算出，跟着一起卡——这就是「指标失真不同步」的来源，指标公式本身没有错。
4. **帮凶**：60 秒自动刷新对每个自选拉一次 `1d limit=2` 快照；对 `BINANCE:*USDT` 永续符号，这等于每分钟走一遍 fapi 分页快照（每页 1500 根），与 hub 的 1 秒 ticker 轮询抢同一个正在抖动的镜像，放大 429/超时概率，制造更多兜底毒报价的机会。

## 修复

- `server/binance-perp.mjs`：兜底报价时间戳改为本机抓取时刻（`Date.now()`），不再冒充源时间；警告文案同步说明。
- `server/history-store.mjs`：`newestQuote` 拒收时间戳超过 `Date.now()+60s` 的报价；已入库的未来毒报价会被之后到达的诚实报价覆盖治愈。
- `src/main.js`：新增 `believableQuote`（时间戳 ≤ 现时 + 60 秒才算可信），`applyLiveEvent` / `refreshWatchlist` / `loadSymbol` / `refreshCurrent` 四处比较全部加闸；载入或刷新时对不可信报价就地消毒成「最后一根 K 线收盘价 + 其时间戳」，不再写进 `quotes`。
- `src/main.js`：60 秒自动刷新不再对全部自选拉 1d 快照——前 47 个自选本就随共享 SSE 更新；`refreshWatchlist` 改为只补流未覆盖的尾部符号，手动刷新按钮仍全量补拉（`force:true`）。
- 数据修复：隔离了 `BINANCE:HYPEUSDT 1d` 缓存中的毒报价；下一次真实 fapi 合并已用诚实报价覆盖（实测 77.012，无未来时间戳）。

## 测试

- `tests/history-store.test.mjs` 新增回归：未来时间戳报价不入库；诚实报价可治愈已中毒缓存；毒报价不能反超。
- 全量 `node --test tests/*.test.mjs`：272 测试，除 3 个 `chart-overlays` 通道工具失败外全部通过；那 3 个失败在本次改动前即存在（属工作区另一批未提交修改），与本次无关。

## 边界

- 服务进程与 dev 监工（`start.mjs --dev`）在文件修改后由 `node --watch`/每请求现读 dist 自动生效；浏览器端刷新页面后客户端修复生效，无需清缓存（`Cache-Control: no-cache`）。
- fapi 镜像抖动是上游现实：PANW 等冷门永续在镜像不可用期间仍会显示滞后报价，但现在客户端会诚实显示滞后（「报价距今 N 秒」），而不是被未来时间戳冻结成假「最新」。
