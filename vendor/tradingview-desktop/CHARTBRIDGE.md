# ChartBridge Desktop adaptation

Upstream: https://github.com/tradesdontlie/tradingview-mcp
Pinned commit: c05b8f5755ed8e64ea242de88ddbf46aa24d56a4
License: MIT; original LICENSE retained.

ChartBridge imports only allowlisted core functions through a worker. Upstream CLI/server/tools are reference files, not installed MCP servers or exposed endpoints. CDP host is fixed to 127.0.0.1; the port is locally configurable. There is no arbitrary JavaScript, shell, remote CDP URL or brokerage order endpoint.

Local changes (2026-11-04):
- Select the visible Monaco editor and tolerate current React ancestry and cold loading.
- Support simplified/traditional Chinese Pine compile controls.
- Verify source writes by reading the editor back.
- Observe editor server responses and actual study IDs; distinguish compiled, applied, failed and unconfirmed. Report Basic indicator limits.
- Count severity 8 compiler errors separately from warnings and deduplicate markers.
- Return a pending status for save dialogs without a confirmed named-script response.
- Read saved script source without replacing the identity of the currently open script.
- Never automatically discard unsaved changes when switching cloud layouts.
- Return actual pane layout after setLayout, including unapplied requests.
- Return screenshots in memory with bounded worker response size.

Cloud layout, replay and data capabilities remain subject to the active TradingView account. Missing permissions are not bypassed.
