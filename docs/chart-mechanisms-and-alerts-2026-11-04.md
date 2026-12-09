# 图表周期、警报生命周期与选中 K 线涨跌幅

本次处理 TSLA 4h / 日线趋势线差异、警报重启与日志，以及选中 K 线缺少涨跌幅。源码先在 `work/chart-mechanisms-20261104/stage` 隔离验证，再发布到正在使用的 18765 服务。

## 参考依据

研究的是各仓库的具体机制，并用 TradingView 官方图表实测补充。四个项目并不是四套独立的图表渲染引擎。

| 项目 | 查到的机制与本次取舍 |
| --- | --- |
| [tradesdontlie/tradingview-mcp](https://github.com/tradesdontlie/tradingview-mcp/blob/c05b8f5755ed8e64ea242de88ddbf46aa24d56a4/src/core/drawing.js) | 通过 TradingView 原生 API 传入时间、价格，创建图形后按 ID 回读端点。采用原始锚点与当前视图分离、实际回读验证的方式。源码中固定等待后仍可能返回空 ID，不能仅凭 success 判定绘图成功。 |
| [atilaahmettaner/tradingview-mcp](https://github.com/atilaahmettaner/tradingview-mcp/blob/9423f47756eb35dbcce2c8ac206784c99962cb1e/src/tradingview_mcp/core/services/screener_provider.py) | 多周期查询保留各周期身份，缓存与部分失败需要明确区分。作为数据完整性排查依据；本次对新旧聚合口径分库，保留缺失小时和缓存状态。其公开 Python 服务不是前端绘图引擎。 |
| [Mathieu2301/TradingView-API](https://github.com/Mathieu2301/TradingView-API/blob/acb37c56e16e93a09647043d9d24a5bcbb4dffc0/src/chart/chart-session.ts) | 按时间去重、切周期重置序列、使用请求代次识别数据。浏览器行情订阅加入代次保护，关闭的旧连接不能把延迟事件和状态送进新视图。其时间单位为秒，本项目仍统一使用毫秒。 |
| [fabston/TradingView-Webhook-Bot](https://github.com/fabston/TradingView-Webhook-Bot/blob/7eff8f9e9e13f350d7a3f258329285eb3a0bbd37/handler.py) | 用于了解提醒分发。HTTP 接收成功不能等同于所有渠道送达。本次要求飞书返回明确成功码，并为每次触发记录独立发送状态。 |

官方依据包括 [交易时段](https://www.tradingview.com/charting-library-docs/latest/connecting_data/time-and-sessions/Trading-Sessions/)、[绘图 API](https://www.tradingview.com/charting-library-docs/latest/ui_elements/drawings/drawings-api/) 和 [跨周期绘图差异说明](https://www.tradingview.com/support/solutions/43000477901-drawings-are-passing-through-different-points-on-another-interval/)。匿名公开图表和官方演示使用 BATS/Cboe 报价，本机使用 Yahoo，因此验证时区分柱起点一致与不同供应商价格差异。

## 修改内容

### 4 小时行情与趋势线

- Yahoo 的纽约常规盘股票、ETF 和主要指数，4h 从纽约 09:30 开始，第二组从 13:30 开始，按日期处理夏令时。期货、外汇等原有分组政策继续由各自数据源决定。
- Yahoo 小时序列中的非整柱报价快照不再混入聚合。源端给出提前收盘时段时，使用实际时段结束时间；缺失小时仍保留为缺失状态。
- 历史游标落在某根 4h 柱内部时，取齐该柱所需小时数据，再按柱起点过滤，避免把部分 OHLC 覆盖到完整历史。
- 旧 UTC 聚合文件保留，新时段口径使用 `us-session-v1` 子目录。历史缓存命中不会混合两种起点。
- 趋势线继续使用 KLineCharts 原生两点直线。显示端点向对应周期的柱起点映射，保存时保留原始时间；切周期、修改颜色和线宽不会改掉原始锚点。真正拖动横向位置才更新对应时间。
- 已加载历史使用真实柱。历史外的纽约常规盘绘图网格处理周末和夏令时；未来交易所特殊休市日尚没有独立日历支持。

### 警报与日志

- 最右侧增加固定纵向工具栏，自选、警报和图形对象共用侧栏；面板收起后工具栏仍可使用。保存最后打开的面板，宽度继续支持拖动与保存。
- 自选表使用单行紧凑布局，显示品种、最新价、涨跌额和涨跌幅。分类改为标题下拉菜单，完整品种名称仍可通过悬停查看。报价更新复用原有行与控件。
- 侧栏采用“警报 / 日志”页签、紧凑列表、搜索、排序和行内按钮。触发或暂停的警报可以重启；运行中可以暂停；可以编辑、删除，双击行可定位图表。
- 重启通过服务端版本检查完成，同一警报 ID 的运行代次递增。旧浏览器快照和旧一轮的发送回执不能覆盖新一轮状态。
- `workspace.sqlite` 中的 `alert_runs` 保存每次触发时的目标、实际价格、说明、时间和发送状态。编辑、重启、删除警报都保留原来的日志快照。原有已触发警报在启动时迁入日志。
- 面板查询最近 500 条；数据库保留历史。清除日志使用已同步的时间界限隐藏旧记录。
- 通知发送使用每次触发独立的幂等标识，失败继续重试。即使原警报重启或删除，先前待发送记录和晚到回执仍有独立归属。
- 实时触发和发送状态更新不替换正在编辑的输入。编辑期间刚触发时，保留输入并提示再次保存确认新目标。
- 飞书 HTTP 200 的空对象、空值、HTML 或缺少成功码的响应均不能标记为已发送。

### 选中 K 线与其他修复

- OHLC 旁新增涨跌额、涨跌幅，使用选中柱的收盘价相对前一根收盘价计算。涨跌额使用当前品种价格精度。前一根不存在时显示未知。
- 十字光标选中历史柱时，实时最新报价不会覆盖该柱的 OHLC 与百分比。
- 历史缓存先写新分块并提交清单，再回收旧分块。模拟清单写入失败后，原缓存仍可读取。
- 缓存代码拒绝目录穿越，并区分冒号、斜线、下划线等不同代码。合法旧缓存按元数据身份读取。
- 乱序旧报价不再制造价格警报的错误穿越。导入及同步回测数字字段拒绝 HTML，表单输出同时转义。

## 验证

- 全量离线测试 350 项通过，构建通过。发布后针对数据库、缓存与警报的 14 项检查再次通过。
- 隔离浏览器真实鼠标操作验证周期切换、线宽修改、拖动、刷新后原始归属、警报重启两次、触发、编辑中触发、删除、服务重启、日志保留和只读权限。浏览器未出现脚本错误。
- 使用本机真实 SK 海力士 5 分钟 OHLCV，鼠标选中后逐点计算百分比，再通过真实订阅入口送入隔离报价，确认选择保持。验收数据与通知通道隔离，未向用户外部联系人发送测试消息。
- 在线重新获取 800 根 TSLA 4h，纽约起点只有 09:30 / 13:30。实际 18765 接口同样返回新的聚合口径，前端响应与当前构建内容一致。
- 生产环境验收使用只读凭据。发布前后绘图哈希一致。发布前源码和 SQLite 在线备份位于 `work/chart-mechanisms-20261104/before-publish`。

主要证据为 `work/chart-mechanisms-20261104/all-tests.log`、`acceptance-1793780366925/result.json`、`live-result.json`、`published.json` 与 `published-sidebar.json`。右侧布局还经过桌面、窄屏、展开收起和鼠标拖宽验证。这是本次已复现范围的修复记录，不代表对整个程序所有缺陷的穷尽审计。
