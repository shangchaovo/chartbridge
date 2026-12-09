# Repository Guidelines

## Project Structure

ChartBridge is a local market-research workbench. `index.html` and `src/main.js` initialize the browser UI. Chart behavior lives in focused modules such as `src/chart-time.js`, shared styles in `src/style.css`, and market logos in `src/assets/logos/`.

`server/index.mjs` routes HTTP, event streams, and MCP requests. `server/market-data.mjs` selects market-data providers, and `server/history-store.mjs` manages cached history. Build and development scripts live in `scripts/`. Edit the source files and regenerate `dist/` with the build command.

## Build, Test, and Development Commands

Use Node.js 22.19 or newer and run commands from the repository root.

| Command | Purpose |
| --- | --- |
| `npm ci --ignore-scripts --no-fund --no-audit` | Install dependencies from the lockfile. |
| `npm run dev` | Watch the server and rebuild browser assets. Refresh the page after frontend edits. |
| `npm run build` | Generate `dist/` and apply the project's KLineCharts patch. |
| `npm start` | Build and serve the app at `http://127.0.0.1:18765/`. |
| `npm test` | Run the full Node.js test suite. |

## Coding Style and Naming

Use native ES modules, with `.js` for browser code and `.mjs` for Node.js modules. Use kebab-case filenames and camelCase functions. Follow the surrounding indentation, typically two spaces. The project has no configured linter or formatter. Keep UI labels and user-facing errors in Chinese.

## Testing

Use `node:test` with `node:assert/strict`. Name tests after the module, for example `tests/chart-time.test.mjs`. Run that file with `node --test tests/chart-time.test.mjs`. Keep provider tests reproducible with mocked HTTP responses, fake sockets, and fixtures in `tests/fixtures/`. Cover the changed behavior and relevant failure cases. The test command has no coverage-percentage gate.

## Commits and Pull Requests

Use a short subject describing the change. History includes Chinese summaries and English subjects such as `feat: expand chart tools, market feeds, and shared research`. In a pull request, explain the user-visible effect and how you verified it. Link the related issue when one exists and include a screenshot for visual changes.

## Market Data and Local State

Preserve provider timestamps, leave missing candles as gaps, and identify stale-cache fallbacks in the UI. Keep local workspace data, credentials, and diagnostic output in their ignored locations under `data/`, `work/`, or local environment files.

币安 TradFi 股票永续（`underlyingType=EQUITY`）与其 TradingView 镜像的K线是合约原始价，不随正股拆股回溯；`server/split-adjust.mjs` 在取数路径（`binance-perp.mjs`、`tradingview-feed.mjs`）按 Yahoo 拆股事件回溯（价格×den/num、成交量×num/den、成交额不变），启动时经 `migrateSplitHistory` 修正存量缓存。切换边界按 (合约, 拆股, 周期) 固定在 `data/candles/split-adjust-state.json`，边界处必须能观测到拆股比例的跳变，否则视为上游已自行回溯并跳过。Yahoo/TradingView 的正股K线本身已回溯，不要对它们二次调整。
