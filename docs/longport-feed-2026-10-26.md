# 长桥 OpenAPI 行情接入:港美股实时推送 + 原生 K 线

日期:2026-10-26。接用户要求"降低延迟、提升真实度,币安美股直接接交易所 API,美股用长桥 API,多数据源 fallback 综合最优"。

## 数据源矩阵(接入后)

| 市场 | 主通道 | 延迟 | 备选(fallback) |
|---|---|---|---|
| 加密现货 (BTCUSDT 等) | 币安官方 WS 推送 | 毫秒级 | OKX/Kraken WS、REST 快照 |
| 币安美股永续 (BINANCE:TSLAUSDT 等) | fapi 镜像 1s 轮询(本机 fstream 不推帧,实测) | 1–3s | — |
| 美股 · 长桥通道 (LONGPORT:AAPL 等) | 长桥 OpenAPI WS 推送(命令 101) | 秒级盘中 | 新浪 3s 轮询、Yahoo 1m |
| 美股 · 默认通道 (AAPL 等) | 新浪 3s 轮询(盘中) | 3s+ | Yahoo |
| 港股 (0700.HK / LONGPORT:00700) | Yahoo/新浪 | 分钟级 | 长桥通道(推荐) |

同一标的"谁时间戳新用谁"的合并逻辑(`quotes` Map、hub `publish`)自动做多源竞争,fallback 无需显式配置。

## 实现(全部自移植,零新增依赖)

`server/longport-feeds.mjs`(新文件,~470 行):

- **帧协议**:请求/响应/推送三种包布局(header 低 4 位=类型,bit5=gzip)。实测踩坑:响应 body 从 offset **10**(header1+cmd1+rid4+status1+len3),推送 body 从 offset **5**(header1+cmd1+len3)。
- **protobuf 最小编解码**:varint/LEN 字段。LEN 一律保留字节,不猜 utf8(lp_ws.py 的"尽力解码"会把恰好可打印的嵌套消息变 string,下游 Buffer.concat 炸——不复刻该坑)。varint 统一转 Number(时间戳/成交量均在 2^53 内)。
- **HMAC 签名**:canonical = `METHOD|uri|params|authorization:…\nx-api-key:…\nx-timestamp:…\n|…|`,sign_str = `HMAC-SHA256|sha1(canonical)`,与官方 how-to-access-api 一致。
- **HTTP 走代理 CONNECT 隧道**(本机直连 openapi 主机不通,实测 0.6–1.1s 失败);WS 经 `exchange-feeds.mjs` 的 `createTunnelAgent`。
- **LongportSession**:与 OKX/Kraken PushSession 同语义(增量订阅/退避/断线退避/stale 60s 自检);鉴权 cmd=2 + 一次性 socket token(90 天 Token 有效期,凭据在 `D:/Projects/longport_bridge/keys.json`);心跳 cmd=1 每 20s。
- **K 线**:命令 19(近期)/27(历史),单次 ≤800 根,沿时间向前补页;模块级共享会话(热 ~0.5s,空闲 10 分钟回收),坏会话自动重建一次。
- **时间戳**:长桥全量秒级,解码层统一 ×1000 转毫秒(项目内口径)。
- **符号**:图表 `LONGPORT:AAPL` → `AAPL.US`;`LONGPORT:00700` → `00700.HK`(前导零保留);反向 `00700.HK` → `LONGPORT:700`。

`server/market-hub.mjs`:懒初始化(`ensureLongport()`——首个 LONGPORT 订阅才读凭据建连,无凭据时 `feeds.longport.status='absent'`,不阻塞其他行情);推送事件进 `publish` 扇出;推送活跃时跳过快照轮询。测试可注入 `longportSession`。

`server/market-data.mjs`:`fetchCandles`/`fetchHistoryPage` 路由 LONGPORT: 前缀;`LONGPORT_CATALOG` 独立导出(不并入 SYMBOL_CATALOG——搜索结果里 "AAPL" 是一个标的,不是每个数据通道一个条目)。

## 实测数据

- 端到端(生产服务):订阅 LONGPORT:AAPL + 00700,25s 收 10 条报价;AAPL 盘前实时跳动 345.64→345.63;K 线收盘价与 Yahoo/长桥 Python 端一致。
- 延迟:冷启动(token+TLS+auth+命令)4–7s(受本机代理 2–3.5s RTT 支配);共享会话热请求 0.5–0.7s;推送连接保持后毫秒级到达。
- 额度:免费档 500 标的订阅;本接入仅订阅用户图表里的标的,远低于上限。

## 测试

`tests/longport-feeds.test.mjs`(新,6 用例全离线):帧编解码三布局往返、protobuf 嵌套字节保真、符号双向转换、K 线/报价/推送解码、会话增量订阅与坏包容错、hub 懒初始化与注入。全量 282/282 通过。

## 边界与已知限制

- 凭据 Token 有**下单权限**(长桥无只读 key),代码只调行情命令(1/2/6/7/19/27),不碰交易接口;凭据路径在 server/longport-feeds.mjs 顶部常量,不写日志。
- 本机到长桥链路必须走代理 `127.0.0.1:10808`;代理挂掉时长桥源自动缺席,其他源不受影响。
- 美股实时性取决于用户长桥行情套餐:有 LV1 套餐则是交易所级实时;免费档推送为 15 分钟延迟快照(盘中),但 K 线与收盘口径不受影响。
- 90 天 Token 过期后长桥源缺席(状态 absent),更新 `longport_bridge/keys.json` 后重启服务即恢复。
