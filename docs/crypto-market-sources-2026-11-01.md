# 加密行情来源、设备接替与验证

在图桥底部打开「行情来源与状态」。当前图表把 K 线和最新报价分别列出，包含交易所、产品类型、来源主机、取数设备和时间。打开面板会检查三家交易所各自的 USDT 现货和线性永续。每条记录标明实际检测时间与耗时。界面的时间使用北京时间。

## 交易所与代码

| 交易所 | BTC 现货 | BTC 永续 | 接口说明 |
| --- | --- | --- | --- |
| Bitget | `BITGET:BTCUSDT` | `BITGET:BTCUSDT.P` | [Bitget 公开行情](https://www.bitget.com/docs/catalog/market/market-data) |
| Gate | `GATE:BTCUSDT` | `GATE:BTCUSDT.P` | [Gate 现货](https://www.gate.com/docs/developers/apiv4/en/spot/) · [Gate 永续](https://www.gate.com/docs/developers/apiv4/en/futures/) |
| KuCoin | `KUCOIN:BTCUSDT` | `KUCOIN:BTCUSDT.P` | [KuCoin 现货 K 线](https://www.kucoin.com/docs-new/rest/spot-trading/market-data/get-klines) · [KuCoin 永续 K 线](https://www.kucoin.com/docs-new/rest/futures-trading/market-data/get-klines) |

搜索支持完整代码。目录预置 BTC、ETH、SOL、XRP、DOGE，目录外产品由交易所实际响应确认。新增通道使用公开 REST 行情，已订阅品种目标每 5 秒轮询，实际间隔受请求耗时和队列影响。Gate 和 KuCoin 的永续成交张数按该合约的官方面值换算为币数，成交额保留源端 USDT 字段。Gate 的报价时间使用交易所响应头 `X-Out-Time`，面板另列本机取数时间。

## 取数设备

实例配置位于未纳入版本管理的 `data/market-peer.json`。`sshHost` 指向 Mac mini 的私网 SSH 别名。SSH 校验主机密钥后，通过标准输入输出传递公开行情 GET 和原始响应。Tailscale 要求重新验证时，本机设备卡片可打开正在等待的官方验证页。

所有已连接的设备同时请求同一交易所、同一标的、同一 URL。首个有效新鲜响应到达后，最多再等 180 毫秒，在已收到的合格结果中按来源时间择优。每台设备分别记录行情主机、状态和耗时，保留独立的请求并发限额，避免一个较慢的交易所占满整台设备。设备区对 Bitget 和 Gate 的 BTC/USDT 现货分别做同源对照，用于区分私网连接和真实行情可达性。

### GrokBot 行情专线

Windows 使用 `grokTicket` 核对云端的加密连接身份。云端每次生成随机挑战，只有能用已配对 Ed25519 私钥签名的客户端才会连接到 `market-peer.py`。助手只接受白名单中交易所和行情网站的公开 HTTPS GET，交易所返回的原始内容交给图桥现有解析器。GrokBot 的聊天回复独立用于人工核验。[加密传输组件 dumbpipe v0.40.1](https://github.com/n0-computer/dumbpipe/releases/tag/v0.40.1)

Windows 的 `dumbpipe.exe` 和配对私钥放在用户主目录的 `.chartbridge/market-relay/` 中。云端工作区 `/workspace/chartbridge-market-relay/` 保存行情脚本、已配对的客户端公钥和自己的连接身份文件。脚本 `grok-market-bridge.py` 通过用户私有 UNIX 套接字连接行情助手，转发进程退出时由它重新启动。实例配置和密钥保存在各自设备上。

图桥与已配对的取数助手每 12 秒检查一次专线心跳。单个行情请求超时后释放自己的名额。私网传输中断时图桥会主动重连，连续失败的退避上限为 30 秒，私网连通性和交易所实际返回的行情分别显示。

若 Grok 云电脑重启后面板长时间显示「连接中断」，可以让 GrokBot 在云电脑执行以下命令。单实例锁会防止启动第二份。首次验收时该云环境没有用户级 systemd 或 cron，整台云电脑的开机自启动尚不能保证。

```sh
cd /workspace/chartbridge-market-relay && nohup python3 -I -u grok-market-bridge.py >> bridge.nohup.out 2>&1 &
```

## 整家交易所中断

启用自动更新时，符合条件的 USDT 加密市场可以自动展示另一家交易所同币种、同报价币、同市场类型的备用图。备用图使用独立图表实例，明示备用代码、设备和更新时间，继续探测原市场。原市场恢复后自动返回。画线、缓存键、共享图表操作和价格提醒各自绑定原交易所代码。无法验证新鲜备用行情时，界面报告失败或标记上次快照。此机制覆盖行情获取，网页服务仍由运行图桥的主机提供。

## 验证记录

- 本机服务从六个 BTC 市场分别取回 800 根连续 5 分钟 K 线。2026 年 11 月 1 日北京时间 00:35 开盘的已收盘 K 线，六个市场的 OHLC、币数量与 USDT 成交额均与各自交易所的原始响应一致。
- Grok Bot 从云端单独查询三家交易所的 BTC 现货，同一根已收盘 K 线的收盘价和成交量与本机三组结果一致。Grok Bot 的回复确认了单次独立核验，现有连接模式可通过图桥的只读 MCP 查询状态。
- 在隔离实例中让 Bitget 请求失败，真实 Chrome 自动显示另一家交易所的 BTC 永续，恢复 Bitget 后自动回到原图。前后共享标的和画线一致。真实 18765 服务的 ETH 六通道检测也通过了只读 MCP。
- BTC、ETH、SOL、XRP、DOGE 在三家交易所的现货和永续共 30 个市场均已通过 5 分钟 K 线和报价检查。此为抽查结果，实时状态以面板的检测时间为准。
- Mac mini 已完成 Tailscale 私网认证。在独立的同版本实例里只让 Windows 到 Gate 的行情请求失败，Gate BTC 现货和 USDT 永续的 K 线与报价均从实机 Mac mini 返回。随后真实 18765 服务也观测到 Windows 的 Gate 探测超时、Mac mini 的 Gate 探测成功。两条 Gate 通道选用了 Mac mini，Bitget 和 KuCoin 的四条通道选用了 Windows。
- 北京时间 01:22，GrokBot 云端独立核验了 Bitget BTC/USDT 现货。连接行情专线后，真实 18765 服务观测到三台设备都有成功的交易所响应，其中 Bitget BTC 现货 K 线与报价均选中了 GrokBot 云端。隔离测试模拟 Windows 到 Bitget 断路、Mac mini 私网断开，Bitget BTC 现货和 USDT 永续的 K 线与报价都由真实 Grok 云电脑取得。无效签名未得到行情，经过配对的客户端请求非白名单地址也被拒绝。
- 三台设备独立取得 Gate 在北京时间 00:35 开盘的同一根已收盘 BTC/USDT 5 分钟 K 线，交易所返回的全部字段逐项相同。收盘价为 77583.9 USDT，成交量为 12.28503 BTC。
- 隔离浏览器演练中，前两路不可用时，原 Bitget BTC 永续图仍显示了 800 根 5 分钟 K 线和来自 GrokBot 云端的最新报价。另一次演练单独中断了图桥的云端传输客户端，经过重试间隔后成功重新配对，Bitget 和 Gate 再次返回了行情。
