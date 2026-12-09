# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

ChartBridge (图桥, formerly 山海/Shanhai): a local trading-research workbench — real market data, KLineCharts rendering, drawing tools, position planning, experimental Pine v5/v6, and an MCP server so AI agents share the same chart context. UI, comments, and error messages are in Chinese; keep that convention.

## Commands

```sh
npm run dev        # dev server: builds, then --watch server/ + rebuild src/ on change; frontend changes need a browser refresh
npm test           # all tests (node --test tests/*.test.mjs), fully offline — tests mock globalThis.fetch / inject fake sockets
node --test tests/market-data.test.mjs          # one file
node --test --test-name-pattern "future-stamped" tests/history-store.test.mjs  # one test by name
npm run build      # regenerate dist/ (also runs via prestart)
npm start          # serve dist/ + API on 127.0.0.1:18765 (TERMINAL_PORT/HOST env to override)
npm run start:lan  # LAN mode with access credentials
```

Runtime deps are only `ws`, `klinecharts`, `pinets`, and the MCP packages. No bundler, no TypeScript, no linter. Browser modules (`src/*.js`) are native ESM loaded directly; `scripts/build.mjs` only copies `src/` to `dist/`, rewrites the two vendor imports (klinecharts/pinets) to `/vendor/`, and **patches KLineCharts** via `scripts/patch-klinecharts.mjs` — that patch has an exact-match guard and will throw if the upstream source changes; review it before "fixing" the build.

The server serves `dist/` per-request with no caching, so after `npm run build` the running server picks up frontend changes without restart; server changes need `node --watch` (dev) or a restart.

## Architecture

Two halves, plain ESM on both sides:

**`server/` — Node HTTP (no framework).** `index.mjs` is a hand-rolled router holding all endpoints (`/api/candles`, `/api/stream` SSE, `/api/chart/*`, `/api/workspace-sync`, `/mcp`, static files) plus env/config. Everything else is a module with a narrow export surface.

**`src/` — browser modules.** `main.js` (~2400 lines) is the composition root: chart init, SSE wiring (`LiveFeed`), workspace state, drawings, position overlays, Pine editor. It imports ~50 small modules; when touching UI behavior, expect the relevant logic to live in a dedicated module (`drawing-*.js`, `chart-*.js`, `position-*.js`, `shortcuts.js`, …) and to have a matching offline test.

### Market data flow (the core)

`market-data.mjs` routes a symbol to a provider adapter — **prefix decides everything**:

| Symbol shape | Provider module |
| --- | --- |
| bare `BTCUSDT`/`BTCUSDC`… | Binance spot (`data-api.binance.vision`) |
| `OKX:x-y`, `KRAKEN:x/y` | `exchange-feeds.mjs` (WS decoders + REST candles) |
| `BINANCE:xxxUSDT` | `binance-perp.mjs` for history and `market-hub.mjs` for official futures ticker and kline pushes on `fstream.binance.com/market/stream`. A temporary REST outage can use verified history for the exact Binance perpetual on TradingView. |
| `LONGPORT:AAPL` / `LONGPORT:00700` | `longport-feeds.mjs` (OpenAPI: WS push + native klines; frame protocol/protobuf/HMAC self-ported, zero deps; credentials live **outside the repo** in `D:/Projects/longport_bridge/keys.json`, token has order permission — quote commands only) |
| `PYTH:…`, `COINBASE:…`, `BINANCE:xxxUSD` | `watchlist-feeds.mjs` / `pyth-feed.mjs` |
| `SINA:…` (domestic futures only; A-shares and `.SS/.SZ` were removed 2026-10-26) | `public-feeds.mjs` |
| everything else | Yahoo |

Live quotes fan out through `MarketHub` (`market-hub.mjs`): one upstream session per provider (Binance WS + OKX/Kraken/Longport `PushSession`/`LongportSession` with incremental subscribe, backoff reconnect, stale self-check), then `publish()` dedupes by sourceTime and fans out to SSE clients, alerts, and snapshots. REST history goes through `index.mjs candles()`, which layers an on-disk chunk cache (`history-store.mjs`) under network fetch and serves stale-on-error.

### Non-negotiable data-integrity rules

These are enforced in code and tests; do not weaken them:

- **Never fabricate prices.** No synthetic bars, no interpolation to fill gaps, no "fake it till upstream responds". Invalid upstream rows are dropped with a warning; failures surface as errors or disclosed stale cache.
- **Source timestamps are authoritative.** Every quote/candle carries `meta.sourceTime`, `receivedAt`, `ageMs`, `delayMinutes`; the UI renders delay honestly instead of guessing.
- **Future-stamped quotes are quarantined.** The 2026-10-26 incident: a fallback quote using a forming bar's `closeTime` (≈14h in the future) froze the whole watchlist because every "newer wins" comparison lost. Guards: `believableQuote` in `src/main.js` (timestamp ≤ now+60s), `newestQuote` in `history-store.mjs` (rejects/heals), and `binPerpCloseQuote` bounds a fallback by both the bar's time and the observation time. Keep all three when touching quote comparison or cache merge.
- Provider fallbacks must disclose mode switches (`onMode` → status events), and multi-source races resolve by "newest believable timestamp wins" in the `quotes` map — no priority overrides.

### Cross-cutting conventions

- Proxy tunneling (`proxyFromEnv`/`createTunnelAgent` in `exchange-feeds.mjs`) is shared by OKX, Kraken, and Longport; direct connection is tried first and falling back to the local proxy must be disclosed via status events.
- Aggregation honesty: 4h bars are UTC-bucket aggregates with a fixed disclosure note; Coinbase weekly uses its own week offset. If you add an interval, write the caveat into `meta.warnings` in Chinese.
- Workspace/shared state persists in untracked `data/` (`workspace.json`, `candles/series/`, credentials, notify config). The workspace-store serializes writes through `enqueueState`.
- MCP tools (`server/mcp.mjs`) must stay read-only-by-default; write tools require editor role and version-guarded chart operations (`baseRevision`, `batchId`).

## Testing conventions

`tests/<module>.test.mjs` mirrors the module. Style: `node:test` + `assert/strict`, `mock.method(globalThis, 'fetch', …)` for HTTP, `EventEmitter` fake sockets for WS, `jsonResponse()` helper for Response objects. Tests never touch the network or real credentials — if your feature needs keys, inject them (see `longportSession` injection in `market-hub.mjs` tests). A `tests/history-store.test.mjs` case pins the future-timestamp quarantine; extend it if you touch quote merging.

## Ops notes

- Domestic futures (`SINA:`/`TQ:`) are disabled via `market-scope.mjs assertSymbol` (422 `MARKET_DISABLED`); account feeds exist but are gated the same way.
- Longbridge requires the local proxy (`127.0.0.1:10808`); if it's down, the Longport feed reports absent and everything else keeps working — that graceful absence is the expected failure mode for any optional feed.
- User-facing strings (errors, warnings, toasts) are Chinese; source-code comments are Chinese too, and terse. Match the surrounding density — much of `server/` is written in a compact single-line style.
- Change records go in `docs/<topic>-<date>.md` (Chinese), including what was measured, what failed, and boundaries. Write one for non-trivial fixes.
