#!/usr/bin/env node
/**
 * ChartBridge Automated Headless Chrome/Edge E2E Regression Backtest.
 *
 * Zero extra npm dependencies — uses built-in `chrome-remote-interface` from package.json.
 * Boots an isolated temporary `server/index.mjs` with pre-seeded deterministic candle history
 * in os.tmpdir() on an ephemeral port (never touches the user's real workspace or data/).
 *
 * Usage:
 *   node scripts/ci-e2e.mjs
 *
 * Optional env:
 *   CHROME_PATH   Override browser executable path
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import CDP from 'chrome-remote-interface';
import { createHistoryStore } from '../server/history-store.mjs';
import { DRAWING_GROUPS } from '../src/drawing-catalog.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VIEWPORT = { width: 1440, height: 900 };
const SYMBOL = 'BTCUSDT';
const INTERVAL = '1d';
const DRAWING_KEY = `${SYMBOL}|${INTERVAL}`;
const SUB_PANE_SKIP = new Set(['MA', 'EMA', 'BOLL', 'SAR', 'BBI', 'AVP']);

const TOOL_TO_GROUP = new Map();
for (const group of DRAWING_GROUPS) {
  for (const [toolName] of group.tools) {
    TOOL_TO_GROUP.set(toolName, group.id);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function fmtMs(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * Find an available TCP port on 127.0.0.1 in the range 1024..65535.
 */
function getFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = net.createServer();
    server.unref();
    server.on('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => {
        if (err) return rejectPort(err);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          return rejectPort(new Error(`Allocated invalid ephemeral port: ${port}`));
        }
        resolvePort(port);
      });
    });
  });
}

/**
 * Auto-detect Chrome / Chromium / Edge executable across macOS, Windows, and Linux.
 */
function detectBrowserBinary() {
  const override = process.env.CHROME_PATH || process.env.CI_CHROME_PATH;
  if (override && existsSync(override)) return override;

  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    );
  } else if (process.platform === 'win32') {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    candidates.push(
      join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local ? join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      local ? join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
      join(pf, 'Chromium', 'Application', 'chrome.exe'),
      join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    );
  }

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }

  // PATH lookup fallback
  const finder = process.platform === 'win32' ? 'where' : 'which';
  const names = process.platform === 'win32'
    ? ['chrome', 'msedge', 'chromium']
    : ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'];
  for (const name of names) {
    const res = spawnSync(finder, [name], { encoding: 'utf8', windowsHide: true });
    if (res.status === 0 && res.stdout) {
      const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find((s) => s && existsSync(s));
      if (first) return first;
    }
  }
  throw new Error('Could not find Chrome, Chromium, or Edge binary. Set CHROME_PATH to specify one.');
}

/**
 * Generate realistic deterministic OHLCV bars for offline-safe, fast E2E runs.
 */
function generateDeterministicBars(count, stepMs, nowMs) {
  const alignedEnd = Math.floor(nowMs / stepMs) * stepMs;
  const start = alignedEnd - (count - 1) * stepMs;
  const bars = [];
  let prevClose = 88500;
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i * 0.14) * 2600 + Math.cos(i * 0.055) * 1800;
    const target = 89500 + wave;
    const open = prevClose;
    const close = Number((open * 0.65 + target * 0.35 + Math.sin(i * 1.37) * 420).toFixed(2));
    // Periodic tall candles help exercise weak/strong magnet thresholds cleanly
    const tallBoost = i % 11 === 0 ? 1400 : 380;
    const high = Number((Math.max(open, close) + tallBoost + Math.abs(Math.sin(i * 0.91)) * 520).toFixed(2));
    const low = Number((Math.min(open, close) - tallBoost - Math.abs(Math.cos(i * 0.77)) * 520).toFixed(2));
    const volume = Number((1200 + Math.abs(Math.sin(i * 0.43)) * 4500 + (i % 7 === 0 ? 2200 : 0)).toFixed(2));
    bars.push({
      timestamp: start + i * stepMs,
      open,
      high,
      low,
      close,
      volume,
      turnover: Number((volume * close).toFixed(2)),
    });
    prevClose = close;
  }
  return bars;
}

async function seedIsolatedCandles(dataDir) {
  const now = Date.now();
  // Pre-seed fresh public-catalog.json so GET /api/catalog skips live Binance network fetch
  await writeFile(join(dataDir, 'public-catalog.json'), JSON.stringify({
    results: [],
    binancePerpetuals: {
      fetchedAt: now,
      sourceUrl: 'ci-seed',
      schemaVersion: 3,
    },
  }));
  // Pre-seed deterministic Equation News fixtures (loaded offline when TERMINAL_DISABLE_EQUATION_NEWS=1)
  await writeFile(join(dataDir, 'equation-news.json'), JSON.stringify({
    items: [
      {
        no: 90001,
        channels: ['main'],
        source: 'EquationNews',
        titleZh: '比特币现货 ETF 单日净流入超 5 亿美元',
        titleEn: 'Bitcoin spot ETFs record $500M daily net inflow',
        coins: ['BTC'],
        category: 'macro',
        sentiment: 'bullish',
        severity: 'high',
        aiSummary: ['机构资金持续流入', '突破关键阻力位'],
        url: 'https://eqn.news/90001',
        time: now - 5 * 60_000,
      },
      {
        no: 90002,
        channels: ['tradfi'],
        source: 'EquationNews',
        titleZh: '美联储官员称通胀放缓为降息创造空间',
        titleEn: 'Fed official says cooling inflation opens room for rate cuts',
        coins: ['SPY'],
        category: 'macro',
        sentiment: 'bullish',
        severity: 'medium',
        url: 'https://eqn.news/90002',
        time: now - 15 * 60_000,
      },
      {
        no: 90003,
        channels: ['binance'],
        source: 'EquationNews',
        titleZh: '某交易所上线 ETH 永续新合约',
        titleEn: 'Exchange lists new ETH perpetual contract',
        coins: ['ETH'],
        category: 'listing',
        sentiment: 'neutral',
        severity: 'low',
        url: 'https://eqn.news/90003',
        time: now - 30 * 60_000,
      },
    ],
  }));

  const store = createHistoryStore(join(dataDir, 'candles', 'series'));
  const intervals = [
    ['1d', 86_400_000, 260],
    ['4h', 14_400_000, 260],
    ['1h', 3_600_000, 260],
    ['15m', 900_000, 220],
    ['1w', 604_800_000, 140],
  ];
  for (const [interval, stepMs, count] of intervals) {
    const bars = generateDeterministicBars(count, stepMs, now);
    const last = bars.at(-1);
    const prev = bars.at(-2);
    await store.merge({
      symbol: SYMBOL,
      interval,
      bars,
      exhausted: true,
      quote: {
        symbol: SYMBOL,
        price: last.close,
        open: last.open,
        high: last.high,
        low: last.low,
        prevClose: prev.close,
        volume: last.volume,
        timestamp: now,
      },
      feed: {
        provider: 'ci-seed',
        exchange: 'BINANCE',
        timezone: 'Asia/Shanghai',
        warnings: [],
        exhausted: true,
      },
    });
  }

  // Seed ETHUSDT (1h/4h/1d) so multi-symbol dual-chart E2E can switch right pane offline cleanly
  for (const [ethInterval, stepMs, count] of [['1h', 3_600_000, 220], ['4h', 14_400_000, 180], ['1d', 86_400_000, 180]]) {
    const rawBars = generateDeterministicBars(count, stepMs, now);
    const ethBars = rawBars.map((b) => ({
      ...b,
      open: Number((b.open / 28).toFixed(2)),
      high: Number((b.high / 28).toFixed(2)),
      low: Number((b.low / 28).toFixed(2)),
      close: Number((b.close / 28).toFixed(2)),
    }));
    const ethLast = ethBars.at(-1);
    const ethPrev = ethBars.at(-2);
    await store.merge({
      symbol: 'ETHUSDT',
      interval: ethInterval,
      bars: ethBars,
      exhausted: true,
      quote: {
        symbol: 'ETHUSDT',
        price: ethLast.close,
        open: ethLast.open,
        high: ethLast.high,
        low: ethLast.low,
        prevClose: ethPrev.close,
        volume: ethLast.volume,
        timestamp: now,
      },
      feed: {
        provider: 'ci-seed',
        exchange: 'BINANCE',
        timezone: 'Asia/Shanghai',
        warnings: [],
        exhausted: true,
      },
    });
  }

  // Also seed 1d candles for related BTC sibling symbols so offline related-chart
  // thumbnails & level-transfer previews return 200 OK instead of upstream 502.
  const siblingSymbols = [
    'BITGET:BTCUSDT', 'BITGET:BTCUSDT.P',
    'KRAKEN:BTC/USD',
    'GATE:BTCUSDT', 'GATE:BTCUSDT.P',
    'KUCOIN:BTCUSDT', 'KUCOIN:BTCUSDT.P',
    'BTCUSDC', 'FBTC',
  ];
  const siblingBars1d = generateDeterministicBars(80, 86_400_000, now);
  const siblingBars4h = generateDeterministicBars(80, 14_400_000, now);
  for (const sym of siblingSymbols) {
    for (const [sibInterval, sibBars] of [['1d', siblingBars1d], ['4h', siblingBars4h]]) {
      const sibLast = sibBars.at(-1);
      const sibPrev = sibBars.at(-2);
      await store.merge({
        symbol: sym,
        interval: sibInterval,
        bars: sibBars,
        exhausted: true,
        quote: {
          symbol: sym,
          price: sibLast.close,
          open: sibLast.open,
          high: sibLast.high,
          low: sibLast.low,
          prevClose: sibPrev.close,
          volume: sibLast.volume,
          timestamp: now,
        },
        feed: {
          provider: 'ci-seed',
          exchange: sym.includes(':') ? sym.split(':')[0] : 'BINANCE',
          timezone: 'Asia/Shanghai',
          warnings: [],
          exhausted: true,
        },
      });
    }
  }
}

async function waitForHttpReady(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // keep polling
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

async function connectCdpWithRetry(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const targets = await CDP.List({ host: '127.0.0.1', port });
      const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
      if (pageTarget) {
        return await CDP({ host: '127.0.0.1', port, target: pageTarget });
      }
    } catch (err) {
      lastErr = err;
    }
    await sleep(150);
  }
  throw new Error(`Timed out connecting to Chrome DevTools on port ${port}: ${lastErr?.message || 'unknown error'}`);
}

async function terminateProcess(proc) {
  if (!proc || proc.exitCode !== null || proc.killed) return;
  try {
    proc.kill('SIGTERM');
  } catch {
    // ignore
  }
  const exited = await Promise.race([
    new Promise((res) => proc.once('exit', () => res(true))),
    sleep(1500).then(() => false),
  ]);
  if (!exited && proc.pid) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      try { process.kill(proc.pid, 'SIGKILL'); } catch { /* ignore */ }
    }
  }
}

async function removeDirWithRetry(dirPath, attempts = 6) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      await rm(dirPath, { recursive: true, force: true });
      return;
    } catch {
      await sleep(200);
    }
  }
}

async function runE2eSuite() {
  if (!existsSync(join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html not found — run `node scripts/build.mjs` before running ci-e2e.mjs');
  }

  const browserBin = detectBrowserBinary();
  const serverPort = await getFreePort();
  const cdpPort = await getFreePort();
  const tmpRoot = await mkdtemp(join(tmpdir(), 'chartbridge-ci-e2e-'));
  const dataDir = join(tmpRoot, 'data');
  const chromeProfileDir = join(tmpRoot, 'chrome-profile');
  await mkdir(dataDir, { recursive: true });
  await mkdir(chromeProfileDir, { recursive: true });

  let serverProc = null;
  let chromeProc = null;
  let cdp = null;
  let cleanedUp = false;

  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try { if (cdp) await cdp.close(); } catch { /* ignore */ }
    await terminateProcess(chromeProc);
    await terminateProcess(serverProc);
    await removeDirWithRetry(tmpRoot);
  };

  const onSignal = (sig) => {
    void cleanup().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const serverLogs = [];
  const baseUrl = `http://127.0.0.1:${serverPort}`;

  try {
    console.log(`[E2E] Browser : ${browserBin}`);
    console.log(`[E2E] TempDir : ${tmpRoot} (port ${serverPort}, cdp ${cdpPort})`);
    await seedIsolatedCandles(dataDir);

    serverProc = spawn(process.execPath, [join(ROOT, 'server', 'index.mjs')], {
      cwd: ROOT,
      env: {
        ...process.env,
        TERMINAL_HOST: '127.0.0.1',
        TERMINAL_PORT: String(serverPort),
        TERMINAL_DATA_DIR: dataDir,
        TERMINAL_SERVE_HOSTS: '',
        TERMINAL_DOMESTIC_FUTURES: '0',
        TERMINAL_DISABLE_EQUATION_NEWS: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    serverProc.stdout?.on('data', (c) => serverLogs.push(String(c)));
    serverProc.stderr?.on('data', (c) => serverLogs.push(String(c)));

    await waitForHttpReady(`${baseUrl}/`);

    chromeProc = spawn(browserBin, [
      '--headless=new',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${chromeProfileDir}`,
      `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-popup-blocking',
      '--disable-extensions',
      '--mute-audio',
      'about:blank',
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    cdp = await connectCdpWithRetry(cdpPort);
    const { Page, Runtime, Input, Emulation, Network } = cdp;
    await Promise.all([
      Page.enable(),
      Runtime.enable(),
      Network.enable(),
    ]);
    await Emulation.setDeviceMetricsOverride({
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const jsErrors = [];
    const dialogEvents = [];
    const apiErrors = [];
    let ignoreConsoleAborts = false;

    Runtime.exceptionThrown(({ exceptionDetails }) => {
      const desc = exceptionDetails?.exception?.description
        || exceptionDetails?.text
        || 'Uncaught exception';
      jsErrors.push(`pageerror: ${desc}`);
    });
    Runtime.consoleAPICalled(({ type, args }) => {
      if (type !== 'error') return;
      const text = (args || []).map((a) => a.value ?? a.description ?? '').join(' ').trim();
      if (ignoreConsoleAborts && /ERR_ABORTED|Failed to fetch|Load failed/i.test(text)) return;
      jsErrors.push(`console.error: ${text}`);
    });
    Page.javascriptDialogOpening(({ type, message }) => {
      dialogEvents.push({ type, message });
      // Auto-dismiss so headless Chrome never hangs waiting on a native prompt/alert
      void Page.handleJavaScriptDialog({ accept: false }).catch(() => {});
    });
    Network.responseReceived(({ response }) => {
      if (response.url.startsWith(`${baseUrl}/api/`) && response.status >= 500) {
        // Optional external portfolio bridge (:8791) returns 503 when not running on a CI host
        if (response.status === 503 && response.url.includes('/api/portfolio/')) return;
        apiErrors.push(`${response.status} ${response.url}`);
      }
    });

    // ---- Low-level CDP helpers ----
    async function evalJs(expression) {
      const { result, exceptionDetails } = await Runtime.evaluate({
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (exceptionDetails) {
        throw new Error(`evalJs failed: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
      }
      return result?.value;
    }

    async function waitFor(predicateFn, { timeoutMs = 10_000, intervalMs = 60, label = 'condition' } = {}) {
      const deadline = Date.now() + timeoutMs;
      let lastVal;
      while (Date.now() < deadline) {
        lastVal = await predicateFn();
        if (lastVal) return lastVal;
        await sleep(intervalMs);
      }
      throw new Error(`Timed out waiting for ${label} (last=${JSON.stringify(lastVal)})`);
    }

    async function mouseMove(x, y, { buttons = 0, modifiers = 0 } = {}) {
      await Input.dispatchMouseEvent({
        type: 'mouseMoved',
        x: Math.round(x),
        y: Math.round(y),
        buttons,
        modifiers,
        pointerType: 'mouse',
      });
    }

    async function mouseClick(x, y, { button = 'left', clickCount = 1, modifiers = 0, settleMs = 45 } = {}) {
      const rx = Math.round(x);
      const ry = Math.round(y);
      await mouseMove(rx, ry, { modifiers });
      await sleep(18);
      await Input.dispatchMouseEvent({
        type: 'mousePressed',
        x: rx,
        y: ry,
        button,
        buttons: button === 'left' ? 1 : 2,
        clickCount,
        modifiers,
        pointerType: 'mouse',
      });
      await sleep(22);
      await Input.dispatchMouseEvent({
        type: 'mouseReleased',
        x: rx,
        y: ry,
        button,
        buttons: 0,
        clickCount,
        modifiers,
        pointerType: 'mouse',
      });
      if (settleMs > 0) await sleep(settleMs);
    }

    async function mouseDrag(x1, y1, x2, y2, { steps = 12, stepDelayMs = 16, modifiers = 0, settleMs = 60 } = {}) {
      const sx = Math.round(x1);
      const sy = Math.round(y1);
      const ex = Math.round(x2);
      const ey = Math.round(y2);
      await mouseMove(sx, sy, { modifiers });
      await sleep(20);
      await Input.dispatchMouseEvent({
        type: 'mousePressed',
        x: sx,
        y: sy,
        button: 'left',
        buttons: 1,
        clickCount: 1,
        modifiers,
        pointerType: 'mouse',
      });
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        await Input.dispatchMouseEvent({
          type: 'mouseMoved',
          x: Math.round(sx + (ex - sx) * t),
          y: Math.round(sy + (ey - sy) * t),
          button: 'left',
          buttons: 1,
          modifiers,
          pointerType: 'mouse',
        });
        if (stepDelayMs > 0) await sleep(stepDelayMs);
      }
      await Input.dispatchMouseEvent({
        type: 'mouseReleased',
        x: ex,
        y: ey,
        button: 'left',
        buttons: 0,
        clickCount: 1,
        modifiers,
        pointerType: 'mouse',
      });
      if (settleMs > 0) await sleep(settleMs);
    }

    async function mouseWheel(x, y, deltaY, { deltaX = 0, modifiers = 0 } = {}) {
      await Input.dispatchMouseEvent({
        type: 'mouseWheel',
        x: Math.round(x),
        y: Math.round(y),
        deltaX,
        deltaY,
        modifiers,
      });
    }

    const KEY_DEFS = {
      Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
      Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
      Enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
      Shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 },
      ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
      ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
    };

    async function pressKey(name, { modifiers = 0 } = {}) {
      const def = KEY_DEFS[name] || { key: name, code: name, keyCode: 0 };
      await Input.dispatchKeyEvent({
        type: 'keyDown',
        key: def.key,
        code: def.code,
        windowsVirtualKeyCode: def.keyCode,
        nativeVirtualKeyCode: def.keyCode,
        modifiers,
      });
      await sleep(16);
      await Input.dispatchKeyEvent({
        type: 'keyUp',
        key: def.key,
        code: def.code,
        windowsVirtualKeyCode: def.keyCode,
        nativeVirtualKeyCode: def.keyCode,
        modifiers,
      });
      await sleep(30);
    }

    async function clickSelector(selector) {
      const rect = await evalJs(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      })()`);
      assert(rect && rect.w > 0 && rect.h > 0, `Element not visible/clickable: ${selector}`);
      await mouseClick(rect.x, rect.y);
    }

    async function getChartRoomState() {
      const res = await fetch(`${baseUrl}/api/chart?room=main`);
      assert(res.ok, `GET /api/chart?room=main failed with ${res.status}`);
      const json = await res.json();
      return json.state || {};
    }

    async function getWorkspaceState() {
      const res = await fetch(`${baseUrl}/api/state`);
      assert(res.ok, `GET /api/state failed with ${res.status}`);
      return res.json();
    }

    async function getSavedDrawings() {
      const st = await getChartRoomState();
      return Array.isArray(st.drawings?.[DRAWING_KEY]) ? st.drawings[DRAWING_KEY] : [];
    }

    async function waitChartReady() {
      try {
        await waitFor(async () => evalJs(`(() => {
          const chart = document.querySelector('#chart');
          const canvases = chart ? [...chart.querySelectorAll('canvas')] : [];
          const hasBigCanvas = canvases.some((c) => c.width > 300 && c.height > 150);
          const lastPrice = document.querySelector('#last-price')?.textContent?.trim() || '';
          const hasPrice = lastPrice && lastPrice !== '—' && /[0-9]/.test(lastPrice);
          return hasBigCanvas && hasPrice;
        })()`), { timeoutMs: 15_000, label: 'chart canvas + loaded price' });
      } catch (err) {
        const diag = await evalJs(`(() => ({
          readyState: document.readyState,
          url: location.href,
          canvases: [...document.querySelectorAll('#chart canvas')].map((c) => ({ w: c.width, h: c.height })),
          lastPrice: document.querySelector('#last-price')?.textContent?.trim(),
          dataStatus: document.querySelector('#data-status')?.textContent?.trim(),
          chartMessage: document.querySelector('#chart-message')?.textContent?.trim(),
          ohlc: document.querySelector('#ohlc-row')?.textContent?.trim()?.slice(0, 120),
        }))()`).catch((e) => ({ diagError: e.message }));
        console.error('[E2E] Chart readiness diag:', JSON.stringify(diag));
        if (jsErrors.length) console.error('[E2E] JS errors during boot:\n  ' + jsErrors.join('\n  '));
        if (apiErrors.length) console.error('[E2E] API errors during boot:\n  ' + apiErrors.join('\n  '));
        throw err;
      }
      await sleep(250);
    }

    async function getCandlePaneBox() {
      const box = await evalJs(`(() => {
        const chart = document.querySelector('#chart');
        if (!chart) return null;
        const chartRect = chart.getBoundingClientRect();
        // The main candle pane's main widget canvas sits at the top-left of #chart
        const canvases = [...chart.querySelectorAll('canvas')]
          .map((c) => c.getBoundingClientRect())
          .filter((r) => r.width > 250 && r.height > 120 && Math.abs(r.top - chartRect.top) < 30)
          .sort((a, b) => (b.width * b.height) - (a.width * a.height));
        const r = canvases[0] || {
          left: chartRect.left,
          top: chartRect.top,
          width: Math.max(300, chartRect.width - 80),
          height: Math.max(200, chartRect.height - 130),
        };
        return {
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
          right: r.left + r.width,
          bottom: r.top + r.height,
        };
      })()`);
      assert(box && box.width > 250 && box.height > 140, `Invalid candle pane box: ${JSON.stringify(box)}`);
      return box;
    }

    async function ensureObjectsPanelOpen() {
      const isOpen = await evalJs(`Boolean(document.querySelector('#watchlist-panel')?.classList.contains('objects-open'))`);
      if (!isOpen) {
        await clickSelector('#sidebar-objects');
        await waitFor(() => evalJs(`Boolean(document.querySelector('#drawing-object-list'))`), {
          label: 'objects panel open',
        });
      }
    }

    async function getUiObjectCount() {
      return evalJs(`document.querySelectorAll('#drawing-object-list .drawing-object').length`);
    }

    async function selectTool(toolName) {
      // If tool is already the primary button in its group, click it directly
      const directVisible = await evalJs(`Boolean(document.querySelector('#drawing-tools [data-tool="${toolName}"]'))`);
      if (directVisible) {
        await clickSelector(`#drawing-tools [data-tool="${toolName}"]`);
        return;
      }
      const groupId = TOOL_TO_GROUP.get(toolName);
      assert(groupId, `Unknown drawing tool: ${toolName}`);
      await clickSelector(`#drawing-tools [data-tool-group="${groupId}"]`);
      await waitFor(() => evalJs(`Boolean(document.querySelector('.drawing-flyout [data-choose-tool="${toolName}"]'))`), {
        label: `flyout option ${toolName}`,
      });
      await clickSelector(`.drawing-flyout [data-choose-tool="${toolName}"]`);
    }

    async function clearAllDrawings() {
      await pressKey('Escape');
      await clickSelector('#delete-drawings');
      await waitFor(async () => {
        const saved = await getSavedDrawings();
        const uiCount = await getUiObjectCount();
        return saved.length === 0 && uiCount === 0;
      }, { timeoutMs: 6000, label: 'drawings cleared' });
    }

    async function getMagnetState() {
      return evalJs(`(() => {
        const el = document.querySelector('#magnet-tool');
        if (!el) return null;
        const title = el.getAttribute('title') || '';
        const ariaLabel = el.getAttribute('aria-label') || '';
        const pressed = el.getAttribute('aria-pressed');
        const mode = /强磁/.test(title + ariaLabel) ? 'strong_magnet'
          : /弱磁/.test(title + ariaLabel) ? 'weak_magnet'
          : 'normal';
        const cs = getComputedStyle(el);
        const after = getComputedStyle(el, '::after');
        return {
          mode,
          pressed,
          title,
          ariaLabel,
          className: el.className,
          dataset: { ...el.dataset },
          text: el.textContent.trim(),
          html: el.innerHTML,
          color: cs.color,
          bg: cs.backgroundColor,
          borderColor: cs.borderColor,
          afterContent: after.content,
        };
      })()`);
    }

    async function setMagnetMode(targetMode) {
      for (let i = 0; i < 4; i += 1) {
        const cur = await getMagnetState();
        assert(cur, '#magnet-tool missing');
        if (cur.mode === targetMode) return cur;
        await clickSelector('#magnet-tool');
        await sleep(50);
      }
      throw new Error(`Failed to switch magnet mode to ${targetMode}`);
    }

    async function readCursorAt(x, y) {
      await mouseMove(x, y);
      await sleep(45);
      return evalJs(`(() => {
        const el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
        let cur = el;
        let explicit = '';
        while (cur && cur !== document.body) {
          if (cur.style && cur.style.cursor && cur.style.cursor !== 'auto') {
            explicit = cur.style.cursor;
            break;
          }
          cur = cur.parentElement;
        }
        const computed = el ? getComputedStyle(el).cursor : '';
        return explicit || computed || '';
      })()`);
    }

    async function installFillTextSpy() {
      await evalJs(`(() => {
        if (window.__ciOrigFillText) {
          window.__ciCapturedTexts = [];
          return;
        }
        window.__ciCapturedTexts = [];
        window.__ciOrigFillText = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function(text, x, y, maxWidth) {
          try {
            if (typeof text === 'string' && text.trim()) {
              window.__ciCapturedTexts.push(text.trim());
            }
          } catch {}
          return window.__ciOrigFillText.call(this, text, x, y, maxWidth);
        };
      })()`);
    }

    async function resetAndReadFillTextSpy() {
      return evalJs(`(() => {
        const out = [...(window.__ciCapturedTexts || [])];
        window.__ciCapturedTexts = [];
        return out;
      })()`);
    }

    async function uninstallFillTextSpy() {
      await evalJs(`(() => {
        if (window.__ciOrigFillText) {
          CanvasRenderingContext2D.prototype.fillText = window.__ciOrigFillText;
          delete window.__ciOrigFillText;
          delete window.__ciCapturedTexts;
        }
      })()`);
    }

    const sectionResults = [];
    async function runSection(name, fn) {
      const t0 = performance.now();
      const errBefore = jsErrors.length;
      const apiErrBefore = apiErrors.length;
      try {
        const detail = await fn();
        const newJsErrors = jsErrors.slice(errBefore);
        const newApiErrors = apiErrors.slice(apiErrBefore);
        assert(newJsErrors.length === 0, `JS error(s) during "${name}": ${newJsErrors.join(' | ')}`);
        assert(newApiErrors.length === 0, `API 5xx during "${name}": ${newApiErrors.join(' | ')}`);
        const ms = performance.now() - t0;
        console.log(`  [PASS] ${name} (${fmtMs(ms)})${detail ? ` — ${detail}` : ''}`);
        sectionResults.push({ name, ok: true, ms, detail: detail || '' });
      } catch (error) {
        const ms = performance.now() - t0;
        console.error(`  [FAIL] ${name} (${fmtMs(ms)}): ${error.message}`);
        sectionResults.push({ name, ok: false, ms, detail: error.message });
        // Attempt clean state recovery so subsequent sections still report signal
        await uninstallFillTextSpy().catch(() => {});
        await evalJs(`document.querySelector('#close-modal')?.click()`).catch(() => {});
        await pressKey('Escape').catch(() => {});
      }
    }

    // ---- Navigate & confirm dark theme + 1440x900 ----
    await Page.navigate({ url: `${baseUrl}/` });
    await waitChartReady();
    const isLight = await evalJs(`document.body.classList.contains('light')`);
    assert(!isLight, 'Expected dark theme by default');
    await ensureObjectsPanelOpen();
    await setMagnetMode('normal');
    await clearAllDrawings();

    // =========================================================================
    // (A) All 24 Drawing Tools: create -> verify exists -> delete cleanly
    // =========================================================================
    await runSection('A. All 24 drawing tools (create / verify / delete)', async () => {
      const box = await getCandlePaneBox();
      const px = (fx) => box.left + box.width * fx;
      const py = (fy) => box.top + box.height * fy;

      const persistentTools = [
        { name: 'segment', gesture: 'clicks', pts: [[0.25, 0.35], [0.55, 0.55]] },
        { name: 'rayLine', gesture: 'clicks', pts: [[0.28, 0.45], [0.52, 0.35]] },
        { name: 'horizontalStraightLine', gesture: 'clicks', pts: [[0.40, 0.42]] },
        { name: 'horizontalRayLine', gesture: 'clicks', pts: [[0.30, 0.48], [0.55, 0.48]] },
        { name: 'verticalStraightLine', gesture: 'clicks', pts: [[0.45, 0.45]] },
        { name: 'parallelStraightLine', gesture: 'clicks', pts: [[0.25, 0.42], [0.55, 0.32], [0.40, 0.56]] },
        { name: 'rect', label: 'rect (click-move-click)', gesture: 'rect-click', pts: [[0.28, 0.28], [0.52, 0.58]] },
        { name: 'rect', label: 'rect (drag-to-draw)', gesture: 'rect-drag', pts: [[0.30, 0.30], [0.56, 0.60]] },
        { name: 'longPosition', gesture: 'clicks', pts: [[0.42, 0.45]] },
        { name: 'shortPosition', gesture: 'clicks', pts: [[0.46, 0.45]] },
        { name: 'fibonacciLine', gesture: 'clicks', pts: [[0.26, 0.25], [0.56, 0.65]] },
        { name: 'fibExtension', gesture: 'clicks', pts: [[0.24, 0.58], [0.40, 0.28], [0.52, 0.48]] },
        { name: 'fibTimeZones', gesture: 'clicks', pts: [[0.28, 0.45], [0.42, 0.45]] },
        { name: 'localCircle', gesture: 'clicks', pts: [[0.42, 0.45], [0.52, 0.55]] },
        { name: 'localTriangle', gesture: 'clicks', pts: [[0.28, 0.60], [0.42, 0.28], [0.56, 0.60]] },
        { name: 'localEllipse', gesture: 'clicks', pts: [[0.30, 0.32], [0.54, 0.58]] },
        { name: 'localCurve', gesture: 'clicks', pts: [[0.26, 0.55], [0.56, 0.55], [0.41, 0.28]] },
        { name: 'localPath', gesture: 'path', pts: [[0.25, 0.55], [0.38, 0.35], [0.52, 0.52]] },
        { name: 'localBrush', gesture: 'drag', pts: [[0.28, 0.40], [0.52, 0.52]] },
        { name: 'localHighlighter', gesture: 'drag', pts: [[0.28, 0.50], [0.54, 0.42]] },
        { name: 'infoLine', gesture: 'clicks', pts: [[0.26, 0.38], [0.54, 0.58]] },
        { name: 'anchoredVWAP', gesture: 'clicks', pts: [[0.36, 0.48]] },
        { name: 'regressionChannel', gesture: 'clicks', pts: [[0.26, 0.45], [0.56, 0.45]] },
        { name: 'localNote', gesture: 'note', pts: [[0.44, 0.36]] },
      ];

      let passedTools = 0;
      for (const spec of persistentTools) {
        const label = spec.label || spec.name;
        const dialogsBefore = dialogEvents.length;
        await selectTool(spec.name);

        if (spec.gesture === 'clicks') {
          for (const [fx, fy] of spec.pts) {
            await mouseClick(px(fx), py(fy));
          }
        } else if (spec.gesture === 'rect-click') {
          const [[fx1, fy1], [fx2, fy2]] = spec.pts;
          await mouseClick(px(fx1), py(fy1));
          await mouseMove(px(fx2), py(fy2));
          await sleep(50);
          // Mid-draw selection bar must NOT pop up between Click 1 and Click 2
          const selOpenMidDraw = await evalJs(`!document.querySelector('#drawing-selection')?.classList.contains('hidden')`);
          assert(!selOpenMidDraw, 'rect mid-draw opened #drawing-selection prematurely');
          await mouseClick(px(fx2), py(fy2));
        } else if (spec.gesture === 'rect-drag') {
          const [[fx1, fy1], [fx2, fy2]] = spec.pts;
          await mouseDrag(px(fx1), py(fy1), px(fx2), py(fy2), { steps: 14, stepDelayMs: 14 });
        } else if (spec.gesture === 'path') {
          for (const [fx, fy] of spec.pts) {
            await mouseClick(px(fx), py(fy));
          }
          await pressKey('Escape');
        } else if (spec.gesture === 'drag') {
          const [[fx1, fy1], [fx2, fy2]] = spec.pts;
          await mouseDrag(px(fx1), py(fy1), px(fx2), py(fy2), { steps: 14, stepDelayMs: 12 });
        } else if (spec.gesture === 'note') {
          const [[fx, fy]] = spec.pts;
          await mouseClick(px(fx), py(fy));
          await sleep(80);
          // Commit/dismiss inline edit popover if one opened automatically
          await pressKey('Enter');
          await sleep(40);
          await pressKey('Escape');
          assert(
            dialogEvents.length === dialogsBefore,
            `localNote triggered blocking native dialog (${JSON.stringify(dialogEvents.slice(dialogsBefore))})`,
          );
        }

        // Verify drawing was created & persisted in both backend room state and 图形对象 list
        const created = await waitFor(async () => {
          const saved = await getSavedDrawings();
          const match = saved.find((d) => d.name === spec.name || (spec.name === 'localNote' && d.name === 'simpleAnnotation'));
          const uiCount = await getUiObjectCount();
          return match && uiCount >= 1 ? match : null;
        }, { timeoutMs: 5000, label: `create ${label}` });
        assert(Array.isArray(created.points) && created.points.length >= 1, `${label} has empty points`);

        if (spec.gesture === 'rect-drag') {
          assert(created.points.length >= 2, 'rect drag-to-draw must produce 2 anchors');
          const dx = Math.abs((created.points[1].timestamp ?? 0) - (created.points[0].timestamp ?? 0));
          const dy = Math.abs((created.points[1].value ?? 0) - (created.points[0].value ?? 0));
          assert(dx > 0 || dy > 0, 'rect drag-to-draw collapsed to zero size');
        }

        // Delete cleanly via object list remove button
        await clickSelector(`#drawing-object-list [data-object-remove]`);
        await waitFor(async () => {
          const saved = await getSavedDrawings();
          const uiCount = await getUiObjectCount();
          return saved.length === 0 && uiCount === 0;
        }, { timeoutMs: 5000, label: `delete ${label}` });
        passedTools += 1;
      }

      // Tool #24 (ephemeral): Ruler (`datePriceRange`) + formatted readout & no legend overlap
      await installFillTextSpy();
      await resetAndReadFillTextSpy();
      await selectTool('datePriceRange');
      await mouseClick(px(0.28), py(0.25));
      await mouseMove(px(0.56), py(0.62));
      await sleep(50);
      await mouseClick(px(0.56), py(0.62));
      await sleep(120);
      const rulerTexts = await resetAndReadFillTextSpy();
      await uninstallFillTextSpy();

      // Verify #drawing-selection did NOT open over ephemeral ruler
      const selOnRuler = await evalJs(`!document.querySelector('#drawing-selection')?.classList.contains('hidden')`);
      assert(!selOnRuler, '#drawing-selection should stay hidden while ephemeral ruler is active');

      // Verify #measure-hint (if visible) does NOT overlap #chart-legend / #ohlc-row
      const hintOverlap = await evalJs(`(() => {
        const hint = document.querySelector('#measure-hint');
        const legend = document.querySelector('#chart-legend');
        if (!hint || !legend) return false;
        const cs = getComputedStyle(hint);
        if (cs.display === 'none' || cs.visibility === 'hidden' || hint.classList.contains('hidden')) return false;
        const a = hint.getBoundingClientRect();
        const b = legend.getBoundingClientRect();
        if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
        return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      })()`);
      assert(!hintOverlap, '#measure-hint banner overlaps #chart-legend');

      // Verify ruler rendered cleanly and has NO 6-decimal raw floats
      const rawFloatTexts = rulerTexts.filter((t) => /\d+\.\d{5,}/.test(t));
      assert(
        rawFloatTexts.length === 0,
        `Ruler rendered unformatted raw float(s): ${rawFloatTexts.join(', ')}`,
      );
      const hasRulerBadge = rulerTexts.some((t) => /%|根|天|时|分/.test(t));
      assert(hasRulerBadge, `Expected ruler readout text on canvas, captured: ${rulerTexts.slice(-8).join(' | ')}`);

      await pressKey('Escape');
      const savedAfterRuler = await getSavedDrawings();
      assert(savedAfterRuler.length === 0, 'Ephemeral ruler must not persist into saved drawings');

      return `${passedTools} persistent cases (incl. rect click+drag, localNote) + ruler verified`;
    });

    // =========================================================================
    // (B) All 3 Magnet Modes (off / weak_magnet / strong_magnet)
    // =========================================================================
    await runSection('B. All 3 magnet modes (off / weak / strong + badge)', async () => {
      const box = await getCandlePaneBox();
      const px = (fx) => box.left + box.width * fx;
      const py = (fy) => box.top + box.height * fy;

      const offState = await setMagnetMode('normal');
      const weakState = await setMagnetMode('weak_magnet');
      const strongState = await setMagnetMode('strong_magnet');

      assert(offState.pressed === 'false', 'Magnet OFF should have aria-pressed="false"');
      assert(weakState.pressed === 'true', 'Weak magnet should have aria-pressed="true"');
      assert(strongState.pressed === 'true', 'Strong magnet should have aria-pressed="true"');

      // Verify distinct visual indicator between weak_magnet and strong_magnet (beyond title/aria-label)
      const visuallyDistinct = (
        weakState.text !== strongState.text
        || weakState.className !== strongState.className
        || JSON.stringify(weakState.dataset) !== JSON.stringify(strongState.dataset)
        || weakState.html !== strongState.html
        || weakState.color !== strongState.color
        || weakState.bg !== strongState.bg
        || weakState.borderColor !== strongState.borderColor
        || weakState.afterContent !== strongState.afterContent
      );
      assert(
        visuallyDistinct,
        '#magnet-tool must show a distinct visual indicator between weak_magnet and strong_magnet',
      );

      // Baseline rect in open space near top & bottom of candle pane with Magnet OFF
      await setMagnetMode('normal');
      await selectTool('rect');
      await mouseClick(px(0.30), py(0.08));
      await mouseClick(px(0.55), py(0.90));
      const offRect = await waitFor(async () => (await getSavedDrawings()).find((d) => d.name === 'rect'), {
        label: 'rect in magnet off',
      });
      const openTopPrice = Math.max(offRect.points[0].value, offRect.points[1].value);
      const openBotPrice = Math.min(offRect.points[0].value, offRect.points[1].value);
      const chartSpan = Math.max(1, openTopPrice - openBotPrice);
      await clearAllDrawings();

      // Weak magnet: must NOT yank open-space anchors onto distant candles
      await setMagnetMode('weak_magnet');
      await selectTool('rect');
      await mouseClick(px(0.30), py(0.08));
      await mouseClick(px(0.55), py(0.90));
      const weakRect = await waitFor(async () => (await getSavedDrawings()).find((d) => d.name === 'rect'), {
        label: 'rect in weak_magnet',
      });
      const weakTop = Math.max(weakRect.points[0].value, weakRect.points[1].value);
      const weakBot = Math.min(weakRect.points[0].value, weakRect.points[1].value);
      assert(
        Math.abs(weakTop - openTopPrice) / chartSpan < 0.08,
        `weak_magnet yanked top open-space anchor: got ${weakTop}, expected ~${openTopPrice}`,
      );
      assert(
        Math.abs(weakBot - openBotPrice) / chartSpan < 0.08,
        `weak_magnet yanked bottom open-space anchor: got ${weakBot}, expected ~${openBotPrice}`,
      );
      await clearAllDrawings();

      // Weak magnet: longPosition placement & vertical drag + ruler
      const posX = Math.round(px(0.45));
      const posY = Math.round(py(0.32));
      await selectTool('longPosition');
      await mouseClick(posX, posY);
      const weakPos = await waitFor(async () => (await getSavedDrawings()).find((d) => d.name === 'longPosition'), {
        label: 'longPosition in weak_magnet',
      });
      const entryBeforeDrag = weakPos.points[0].value;
      await mouseDrag(posX + 40, posY, posX + 40, Math.round(py(0.56)), { steps: 10, stepDelayMs: 16 });
      const weakPosAfter = await waitFor(async () => {
        const d = (await getSavedDrawings()).find((item) => item.name === 'longPosition');
        return d && Math.abs(d.points[0].value - entryBeforeDrag) > chartSpan * 0.05 ? d : null;
      }, { timeoutMs: 4000, label: 'longPosition drag in weak_magnet' });
      assert(weakPosAfter.points[0].value < entryBeforeDrag, 'longPosition drag downward should lower entry price');
      await clearAllDrawings();

      await selectTool('datePriceRange');
      await mouseClick(px(0.30), py(0.18));
      await mouseClick(px(0.55), py(0.75));
      await pressKey('Escape');

      // Strong magnet: rect, longPosition, and ruler must all operate cleanly without collapsing/errors
      await setMagnetMode('strong_magnet');
      await selectTool('rect');
      await mouseClick(px(0.30), py(0.20));
      await mouseClick(px(0.55), py(0.75));
      const strongRect = await waitFor(async () => (await getSavedDrawings()).find((d) => d.name === 'rect'), {
        label: 'rect in strong_magnet',
      });
      assert(strongRect.points.length >= 2, 'rect in strong_magnet missing points');
      await clearAllDrawings();

      await selectTool('longPosition');
      await mouseClick(px(0.45), py(0.35));
      await waitFor(async () => (await getSavedDrawings()).find((d) => d.name === 'longPosition'), {
        label: 'longPosition in strong_magnet',
      });
      await clearAllDrawings();

      await selectTool('datePriceRange');
      await mouseClick(px(0.30), py(0.22));
      await mouseClick(px(0.55), py(0.72));
      await pressKey('Escape');

      await setMagnetMode('normal');
      return 'weak/strong visual badge distinct, weak open-space accurate, rect+position+ruler pass all 3 modes';
    });

    // =========================================================================
    // (C) Hover Resize vs Drag Cursor States (rect & longPosition)
    // =========================================================================
    await runSection('C. Hover resize vs drag cursor states (rect & longPosition)', async () => {
      await setMagnetMode('normal');
      await clearAllDrawings();
      const box = await getCandlePaneBox();
      const x1 = Math.round(box.left + box.width * 0.28);
      const y1 = Math.round(box.top + box.height * 0.24);
      const x2 = Math.round(box.left + box.width * 0.56);
      const y2 = Math.round(box.top + box.height * 0.62);

      // 1. Selected rectangle cursors
      await selectTool('rect');
      await mouseClick(x1, y1);
      await mouseClick(x2, y2);
      await waitFor(async () => (await getSavedDrawings()).some((d) => d.name === 'rect'), {
        label: 'rect created for cursor test',
      });
      // Click interior to guarantee rectangle is selected
      await mouseClick((x1 + x2) / 2, (y1 + y2) / 2);
      await sleep(60);

      const nwCursor = await readCursorAt(x1, y1);
      const neCursor = await readCursorAt(x2, y1);
      const topEdgeCursor = await readCursorAt((x1 + x2) / 2, y1);
      const rightEdgeCursor = await readCursorAt(x2, (y1 + y2) / 2);
      const bodyCursor = await readCursorAt((x1 + x2) / 2, (y1 + y2) / 2);

      assert(
        nwCursor === 'nwse-resize',
        `Rect NW corner expected "nwse-resize", got "${nwCursor}"`,
      );
      assert(
        neCursor === 'nesw-resize',
        `Rect NE corner expected "nesw-resize", got "${neCursor}"`,
      );
      assert(
        topEdgeCursor === 'ns-resize',
        `Rect top edge expected "ns-resize", got "${topEdgeCursor}"`,
      );
      assert(
        rightEdgeCursor === 'ew-resize',
        `Rect right edge expected "ew-resize", got "${rightEdgeCursor}"`,
      );
      assert(
        bodyCursor === 'grab',
        `Rect interior body expected "grab", got "${bodyCursor}"`,
      );
      await clearAllDrawings();

      // 2. Selected longPosition cursors
      const cx = Math.round(box.left + box.width * 0.36);
      const cy = Math.round(box.top + box.height * 0.48);
      await selectTool('longPosition');
      await mouseClick(cx, cy);
      await waitFor(async () => (await getSavedDrawings()).some((d) => d.name === 'longPosition'), {
        label: 'longPosition created for cursor test',
      });
      // Ensure selected
      await mouseClick(cx + 35, cy);
      await sleep(60);

      // Scan upward from entry for target edge/handle (`ns-resize`)
      let foundTargetNs = false;
      for (let dy = 14; dy <= Math.min(200, cy - box.top - 8); dy += 6) {
        const c = await readCursorAt(cx + 28, cy - dy);
        if (c === 'ns-resize') { foundTargetNs = true; break; }
      }
      // Scan downward from entry for stop edge/handle (`ns-resize`)
      let foundStopNs = false;
      for (let dy = 14; dy <= Math.min(200, box.bottom - cy - 8); dy += 6) {
        const c = await readCursorAt(cx + 28, cy + dy);
        if (c === 'ns-resize') { foundStopNs = true; break; }
      }
      // Scan rightward along entry line for right width edge/handle (`ew-resize`)
      let foundWidthEw = false;
      for (let dx = 24; dx <= Math.min(260, box.right - cx - 8); dx += 6) {
        const c = await readCursorAt(cx + dx, cy);
        if (c === 'ew-resize') { foundWidthEw = true; break; }
      }
      // Hover body near entry interior (`grab`)
      const posBodyCursor = await readCursorAt(cx + 36, cy);

      assert(foundTargetNs, 'longPosition target edge/handle did not show "ns-resize"');
      assert(foundStopNs, 'longPosition stop edge/handle did not show "ns-resize"');
      assert(foundWidthEw, 'longPosition width edge/handle did not show "ew-resize"');
      assert(
        posBodyCursor === 'grab',
        `longPosition body expected "grab", got "${posBodyCursor}"`,
      );
      await clearAllDrawings();

      return 'rect (nwse/nesw/ns/ew/grab) & longPosition (target ns/stop ns/width ew/body grab)';
    });

    // =========================================================================
    // (D) Sub-Pane Indicator Reordering (↑ / ↓) + Reload Persistence
    // =========================================================================
    await runSection('D. Sub-pane indicator reordering (↑ / ↓) & persistence', async () => {
      // Ensure RSI is added alongside default VOL so we have >= 2 sub-pane indicators
      await clickSelector('#indicators-button');
      await waitFor(() => evalJs(`Boolean(document.querySelector('[data-indicator="RSI"]'))`), {
        label: 'indicator modal open',
      });
      const rsiActive = await evalJs(`document.querySelector('[data-indicator="RSI"]')?.classList.contains('active')`);
      if (!rsiActive) {
        await clickSelector('[data-indicator="RSI"]');
      }
      await clickSelector('#close-modal');
      await waitFor(() => evalJs(`!document.querySelector('#modal')?.open`), {
        timeoutMs: 3000,
        label: 'indicator modal closed',
      });

      const getUiSubPaneOrder = async () => evalJs(`(() => {
        const skip = new Set(${JSON.stringify([...SUB_PANE_SKIP])});
        return [...document.querySelectorAll('#indicator-chips [data-edit-indicator]')]
          .map((b) => b.dataset.editIndicator)
          .filter((n) => n && !skip.has(n));
      })()`);

      const getPersistedSubPaneOrder = async () => {
        const st = await getWorkspaceState();
        const list = Array.isArray(st.indicators) ? st.indicators : [];
        return list.filter((n) => !SUB_PANE_SKIP.has(n));
      };

      const initialOrder = await waitFor(async () => {
        const sub = await getUiSubPaneOrder();
        return sub.includes('VOL') && sub.includes('RSI') ? sub : null;
      }, { timeoutMs: 6000, label: 'VOL + RSI sub-panes active' });

      const volIdx0 = initialOrder.indexOf('VOL');
      const rsiIdx0 = initialOrder.indexOf('RSI');
      assert(volIdx0 >= 0 && rsiIdx0 >= 0, `Expected both VOL and RSI, got ${initialOrder.join(',')}`);

      // Locate either the "Move Up" button for the lower sub-pane or "Move Down" for the upper sub-pane
      const lowerName = rsiIdx0 > volIdx0 ? 'RSI' : 'VOL';
      const upperName = rsiIdx0 > volIdx0 ? 'VOL' : 'RSI';

      const reorderTarget = await evalJs(`(() => {
        const lower = ${JSON.stringify(lowerName)};
        const upper = ${JSON.stringify(upperName)};
        const candidates = [...document.querySelectorAll('#indicator-chips button, #chart button')];
        function meta(btn) {
          return [
            btn.getAttribute('aria-label') || '',
            btn.getAttribute('title') || '',
            btn.textContent || '',
            ...Object.entries(btn.dataset || {}).map(([k, v]) => k + '=' + v),
          ].join(' ');
        }
        // Strategy 1: direct attribute/label mentioning lowerName + up
        let btn = candidates.find((b) => {
          const m = meta(b);
          return m.includes(lower) && /(上移|↑|move.*up|\bup\b|dir=-1|delta=-1)/i.test(m);
        });
        // Strategy 2: button inside the indicator chip for lowerName with ↑ / 上移
        if (!btn) {
          const chips = [...document.querySelectorAll('#indicator-chips .indicator-chip, #indicator-chips > *')];
          const lowerChip = chips.find((c) => (c.textContent || '').includes(lower));
          if (lowerChip) {
            btn = [...lowerChip.querySelectorAll('button')].find((b) => /(↑|上移|上|up)/i.test(meta(b)));
          }
        }
        // Strategy 3: direct attribute/label mentioning upperName + down
        if (!btn) {
          btn = candidates.find((b) => {
            const m = meta(b);
            return m.includes(upper) && /(下移|↓|move.*down|\bdown\b|dir=1|delta=1)/i.test(m);
          });
        }
        if (!btn) {
          const chips = [...document.querySelectorAll('#indicator-chips .indicator-chip, #indicator-chips > *')];
          const upperChip = chips.find((c) => (c.textContent || '').includes(upper));
          if (upperChip) {
            btn = [...upperChip.querySelectorAll('button')].find((b) => /(↓|下移|下|down)/i.test(meta(b)));
          }
        }
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, label: meta(btn) };
      })()`);

      assert(reorderTarget && reorderTarget.w > 0, `Sub-pane reorder ↑/↓ button not found for ${lowerName}/${upperName}`);
      await mouseClick(reorderTarget.x, reorderTarget.y);

      const reordered = await waitFor(async () => {
        const sub = await getUiSubPaneOrder();
        const vi = sub.indexOf(upperName);
        const ri = sub.indexOf(lowerName);
        return vi >= 0 && ri >= 0 && ri < vi ? sub : null;
      }, { timeoutMs: 6000, label: `UI sub-pane order flipped (${lowerName} before ${upperName})` });

      // Wait for debounced PUT /api/state (800ms) to persist the reordered indicators before reload
      await waitFor(async () => {
        const persisted = await getPersistedSubPaneOrder();
        const vi = persisted.indexOf(upperName);
        const ri = persisted.indexOf(lowerName);
        return vi >= 0 && ri >= 0 && ri < vi;
      }, { timeoutMs: 6000, label: 'reordered sub-pane persisted to /api/state' });

      // Reload and verify reordered sub-pane order persists in UI + state
      ignoreConsoleAborts = true;
      await Page.reload();
      await waitChartReady();
      ignoreConsoleAborts = false;
      await ensureObjectsPanelOpen();

      const reloadedOrder = await waitFor(async () => {
        const sub = await getUiSubPaneOrder();
        return sub.includes(lowerName) && sub.includes(upperName) ? sub : null;
      }, { timeoutMs: 6000, label: 'sub-pane order in UI after reload' });

      assert(
        reloadedOrder.indexOf(lowerName) < reloadedOrder.indexOf(upperName),
        `Sub-pane order did not persist across reload: got ${reloadedOrder.join(', ')}`,
      );

      // Verify TradingView-style sub-pane [ A | ↑ | ↓ ] Auto-Scale button:
      // initially aria-pressed="true", turns "false" on manual Y-axis zoom/drag, and clicking A restores "true"
      const autoBtnInfo = await evalJs(`(() => {
        const bar = document.querySelector('#chart .subpane-order-controls');
        const btn = bar?.querySelector('.subpane-auto-btn');
        const chartRect = document.querySelector('#chart')?.getBoundingClientRect();
        if (!bar || !btn || !chartRect) return null;
        const paneEl = bar.parentElement;
        const paneRect = paneEl ? paneEl.getBoundingClientRect() : bar.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        return {
          pressed: btn.getAttribute('aria-pressed'),
          active: btn.classList.contains('active'),
          btnX: br.left + br.width / 2,
          btnY: br.top + br.height / 2,
          // Y-axis widget sits to the right of the sub-pane main widget inside #chart
          yAxisX: Math.min(chartRect.right - 20, paneRect.right + 28),
          yAxisY: paneRect.top + paneRect.height / 2,
        };
      })()`);
      assert(autoBtnInfo, 'Sub-pane .subpane-auto-btn (A) not found');
      assert(
        autoBtnInfo.pressed === 'true' && autoBtnInfo.active,
        `Sub-pane A button expected aria-pressed="true" initially, got ${JSON.stringify(autoBtnInfo)}`,
      );

      // Manual Y-axis wheel zoom + drag on the sub-pane Y-axis should disengage auto-scale (aria-pressed="false")
      await mouseWheel(autoBtnInfo.yAxisX, autoBtnInfo.yAxisY, -220);
      await mouseDrag(autoBtnInfo.yAxisX, autoBtnInfo.yAxisY, autoBtnInfo.yAxisX, autoBtnInfo.yAxisY + 32, {
        steps: 6,
        stepDelayMs: 14,
        settleMs: 80,
      });
      await waitFor(() => evalJs(`document.querySelector('#chart .subpane-order-controls .subpane-auto-btn')?.getAttribute('aria-pressed') === 'false'`), {
        timeoutMs: 4000,
        label: 'sub-pane A button disengaged after manual Y-axis zoom/drag',
      });

      // Clicking A must re-engage auto-scale (aria-pressed="true") and auto-fit the sub-pane
      await mouseClick(autoBtnInfo.btnX, autoBtnInfo.btnY);
      await waitFor(() => evalJs(`(() => {
        const b = document.querySelector('#chart .subpane-order-controls .subpane-auto-btn');
        return Boolean(b && b.getAttribute('aria-pressed') === 'true' && b.classList.contains('active'));
      })()`), {
        timeoutMs: 4000,
        label: 'sub-pane A button restored auto-scale after click',
      });

      // Clean up RSI so subsequent tests have full candle pane height
      await clickSelector(`#indicator-chips [data-remove-indicator="RSI"]`);
      await waitFor(async () => !(await getUiSubPaneOrder()).includes('RSI'), {
        timeoutMs: 5000,
        label: 'RSI removed',
      });

      return `${initialOrder.join('→')} reordered to ${reordered.join('→')}, persisted, & [A] auto-scale verified`;
    });

    // =========================================================================
    // (E) Zoom-Out Visibility (barSpace <= 0.5) & Off-Screen Fib Cull
    // =========================================================================
    await runSection('E. Zoom-out visibility (barSpace <= 0.5) & off-screen Fib cull', async () => {
      await setMagnetMode('normal');
      await clearAllDrawings();
      const box = await getCandlePaneBox();
      const px = (fx) => box.left + box.width * fx;
      const py = (fy) => box.top + box.height * fy;

      // Create a thin rectangle, a horizontal ray, and a fibonacci retracement
      await selectTool('rect');
      await mouseClick(px(0.36), py(0.44));
      await mouseClick(px(0.50), py(0.54));
      await waitFor(async () => (await getSavedDrawings()).some((d) => d.name === 'rect'), {
        timeoutMs: 5000,
        label: 'zoom-out test: rect created',
      });

      await selectTool('horizontalRayLine');
      await mouseClick(px(0.38), py(0.32));
      await mouseClick(px(0.56), py(0.32));
      await waitFor(async () => (await getSavedDrawings()).some((d) => d.name === 'horizontalRayLine'), {
        timeoutMs: 5000,
        label: 'zoom-out test: horizontalRayLine created',
      });

      await selectTool('fibonacciLine');
      await mouseClick(px(0.34), py(0.26));
      await mouseClick(px(0.64), py(0.66));
      await waitFor(async () => (await getSavedDrawings()).some((d) => d.name === 'fibonacciLine'), {
        timeoutMs: 5000,
        label: 'zoom-out test: fibonacciLine created',
      });

      // Zoom out deeply via wheel-down events (down to MIN_BAR_SPACE <= 0.5)
      const midX = px(0.50);
      const midY = py(0.50);
      for (let i = 0; i < 42; i += 1) {
        await mouseWheel(midX, midY, 260);
        await sleep(14);
      }
      await sleep(180);

      // Verify canvas still paints non-empty pixels & all 3 overlays survive deep zoom-out
      const nonBlankPixels = await evalJs(`(() => {
        const canvases = [...document.querySelectorAll('#chart canvas')];
        let painted = 0;
        for (const c of canvases) {
          if (c.width < 200 || c.height < 100) continue;
          const ctx = c.getContext('2d');
          if (!ctx) continue;
          const data = ctx.getImageData(0, 0, Math.min(c.width, 400), Math.min(c.height, 200)).data;
          for (let i = 3; i < data.length; i += 40) {
            if (data[i] > 0) { painted += 1; break; }
          }
        }
        return painted;
      })()`);
      assert(nonBlankPixels > 0, 'Main chart canvases became blank after deep zoom-out');
      assert((await getSavedDrawings()).length === 3, 'Overlays disappeared during deep zoom-out');

      // Reset zoom with #fit-button, keep only fibonacciLine, and test off-screen Fib cull
      await clearAllDrawings();
      await clickSelector('#fit-button');
      await sleep(180);

      await selectTool('fibonacciLine');
      await mouseClick(px(0.58), py(0.24));
      await mouseClick(px(0.82), py(0.68));
      await waitFor(async () => (await getSavedDrawings()).some((d) => d.name === 'fibonacciLine'), {
        label: 'fibonacciLine created for cull test',
      });

      await installFillTextSpy();
      await resetAndReadFillTextSpy();
      // Trigger redraw while Fib is on-screen
      await mouseMove(px(0.50), py(0.45));
      await mouseMove(px(0.52), py(0.46));
      await sleep(80);
      const onScreenTexts = await resetAndReadFillTextSpy();
      const fibRatioRe = /\((?:23\.6|38\.2|50(?:\.0)?|61\.8|78\.6)%\)|\b(?:0\.236|0\.382|0\.5|0\.618|0\.786)\b/;
      assert(
        onScreenTexts.some((t) => fibRatioRe.test(t)),
        `Expected Fib ratio labels while on-screen, captured: ${onScreenTexts.slice(0, 12).join(' | ')}`,
      );

      // Zoom in moderately and pan right aggressively so the Fib on the right moves far off-screen right
      for (let i = 0; i < 8; i += 1) {
        await mouseWheel(px(0.5), py(0.5), -220);
        await sleep(16);
      }
      for (let i = 0; i < 5; i += 1) {
        await mouseDrag(px(0.18), py(0.50), px(0.88), py(0.50), { steps: 10, stepDelayMs: 12, settleMs: 60 });
      }
      await sleep(250);
      await resetAndReadFillTextSpy();
      await mouseMove(px(0.40), py(0.45));
      await mouseMove(px(0.42), py(0.46));
      await sleep(80);
      const offScreenTexts = await resetAndReadFillTextSpy();
      await uninstallFillTextSpy();

      const leakedFibLabels = offScreenTexts.filter((t) => fibRatioRe.test(t));
      assert(
        leakedFibLabels.length === 0,
        `Off-screen Fibonacci labels were NOT culled: ${leakedFibLabels.join(', ')}`,
      );

      await clickSelector('#fit-button');
      await clearAllDrawings();
      return 'deep zoom-out rendered cleanly & off-screen Fib ratio labels culled';
    });

    // =========================================================================
    // (F) Core Chart Flows: wheel zoom + kinetic inertia + dual-chart +
    //     watchlist resizer + Shift+Arrow no-ruler + reload persistence
    // =========================================================================
    await runSection('F. Core chart flows (zoom, inertia, dual, resizer, Shift-guard, reload)', async () => {
      const box = await getCandlePaneBox();
      const px = (fx) => box.left + box.width * fx;
      const py = (fy) => box.top + box.height * fy;

      // 1. Wheel zoom in/out + kinetic drag inertia fling
      await mouseWheel(px(0.5), py(0.5), -200);
      await sleep(30);
      await mouseWheel(px(0.5), py(0.5), 200);
      await sleep(30);
      await mouseDrag(px(0.68), py(0.50), px(0.32), py(0.50), { steps: 6, stepDelayMs: 10, settleMs: 280 });
      await clickSelector('#fit-button');
      await sleep(120);

      // 2. Shift+Arrow must NOT arm the Shift-ruler (#55 Bug #3)
      await pressKey('ArrowLeft', { modifiers: 8 /* Shift */ });
      await sleep(60);
      const shiftArrowArmed = await evalJs(`(() => {
        const hint = document.querySelector('#measure-hint');
        if (!hint) return false;
        const cs = getComputedStyle(hint);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && !hint.classList.contains('hidden') && Boolean(hint.textContent.trim());
      })()`);
      assert(!shiftArrowArmed, 'Shift+ArrowLeft unexpectedly armed Shift-ruler (#measure-hint)');

      // 3. Dual-chart toggle open -> verify secondary renders -> toggle close
      await clickSelector('#layout-button');
      await waitFor(() => evalJs(`(() => {
        const area = document.querySelector('#chart-area');
        const sec = document.querySelector('#chart-secondary');
        const secCanvas = sec?.querySelector('canvas');
        return Boolean(area?.classList.contains('dual') && sec && !sec.classList.contains('hidden') && secCanvas && secCanvas.width > 100 && secCanvas.height > 100);
      })()`), { timeoutMs: 8000, label: 'dual chart open + secondary canvas rendered' });
      await sleep(200);
      await clickSelector('#layout-button');
      await waitFor(() => evalJs(`(() => {
        const area = document.querySelector('#chart-area');
        const sec = document.querySelector('#chart-secondary');
        return Boolean(area && !area.classList.contains('dual') && sec?.classList.contains('hidden'));
      })()`), { timeoutMs: 5000, label: 'dual chart closed' });

      // 4. Watchlist resizer drag + double-click reset
      const resizerBefore = await evalJs(`(() => {
        const r = document.querySelector('#watchlist-resizer');
        const p = document.querySelector('#watchlist-panel');
        if (!r || !p) return null;
        const rr = r.getBoundingClientRect();
        const pr = p.getBoundingClientRect();
        return { rx: rr.left + rr.width / 2, ry: rr.top + rr.height / 2, width: pr.width, ariaNow: Number(r.getAttribute('aria-valuenow')) };
      })()`);
      assert(resizerBefore && resizerBefore.width > 100, 'Watchlist panel/resizer not visible');
      await mouseDrag(resizerBefore.rx, resizerBefore.ry, resizerBefore.rx - 70, resizerBefore.ry, {
        steps: 10,
        stepDelayMs: 14,
        settleMs: 80,
      });
      const resizerAfter = await evalJs(`(() => {
        const r = document.querySelector('#watchlist-resizer');
        const p = document.querySelector('#watchlist-panel');
        return { width: p.getBoundingClientRect().width, ariaNow: Number(r.getAttribute('aria-valuenow')) };
      })()`);
      assert(
        resizerAfter.width >= resizerBefore.width + 40,
        `Watchlist resizer drag did not widen panel (before=${resizerBefore.width}, after=${resizerAfter.width})`,
      );
      // Double-click resizer to reset back to default width
      const resizerNowPos = await evalJs(`(() => {
        const rr = document.querySelector('#watchlist-resizer').getBoundingClientRect();
        return { rx: rr.left + rr.width / 2, ry: rr.top + rr.height / 2 };
      })()`);
      await mouseClick(resizerNowPos.rx, resizerNowPos.ry, { clickCount: 2, settleMs: 80 });

      // 5. Reload persistence (create segment + rect -> reload -> verify restored)
      await clearAllDrawings();
      const box2 = await getCandlePaneBox();
      await selectTool('segment');
      await mouseClick(box2.left + box2.width * 0.25, box2.top + box2.height * 0.35);
      await mouseClick(box2.left + box2.width * 0.55, box2.top + box2.height * 0.55);
      await selectTool('rect');
      await mouseClick(box2.left + box2.width * 0.32, box2.top + box2.height * 0.28);
      await mouseClick(box2.left + box2.width * 0.60, box2.top + box2.height * 0.62);
      await waitFor(async () => (await getSavedDrawings()).length === 2, {
        timeoutMs: 6000,
        label: '2 drawings persisted before reload',
      });
      // Give debounced save / chart room operations a brief moment to settle
      await sleep(250);

      ignoreConsoleAborts = true;
      await Page.reload();
      await waitChartReady();
      ignoreConsoleAborts = false;
      await ensureObjectsPanelOpen();

      await waitFor(async () => {
        const saved = await getSavedDrawings();
        const uiCount = await getUiObjectCount();
        return saved.length === 2 && uiCount === 2;
      }, { timeoutMs: 8000, label: '2 drawings restored after reload' });

      await clearAllDrawings();
      return 'wheel/inertia, Shift-guard, dual-chart, watchlist resizer, reload persistence all passed';
    });

    // =========================================================================
    // (G) Multi-Device Indicator Sync (2 isolated browser contexts via /api/workspace-sync)
    // =========================================================================
    await runSection('G. Multi-device indicator sync (2 isolated contexts: add/reorder/param/remove/reload)', async () => {
      // Track any 4xx on /api/workspace-sync (e.g. 'lab'/'integrations' tab 400 regression)
      const syncHttpErrors = [];
      Network.responseReceived(({ response }) => {
        if (response.url.includes('/api/workspace-sync') && response.status >= 400) {
          syncHttpErrors.push(`${response.status} ${response.url}`);
        }
      });

      // 1. Initialize multi-device WorkspaceSync if not already adopted
      const syncStatusRes = await fetch(`${baseUrl}/api/workspace-sync`);
      assert(syncStatusRes.ok, `GET /api/workspace-sync failed (${syncStatusRes.status})`);
      const syncStatus = await syncStatusRes.json();
      if (!syncStatus.initialized) {
        const adoptRes = await fetch(`${baseUrl}/api/workspace-sync/adopt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: { id: 'ci-device-a', label: 'CI-Device-A' },
            fields: {
              indicators: ['EMA', 'VOL'],
              indicatorParams: { MA: [5, 10, 20], EMA: [12, 26], BOLL: [20, 2], RSI: [14] },
            },
            preferences: {},
          }),
        });
        const adoptText = await adoptRes.text();
        assert(adoptRes.ok, `POST /api/workspace-sync/adopt failed (${adoptRes.status}): ${adoptText}`);
      }
      await sleep(180);

      // 2. Switch to 'lab' and 'integrations' tabs on Device A -> must NOT cause HTTP 400 / block WorkspaceSync
      await clickSelector('.panel-tabs [data-tab="lab"]');
      await sleep(220);
      await clickSelector('.panel-tabs [data-tab="integrations"]');
      await sleep(220);
      await clickSelector('.panel-tabs [data-tab="backtest"]');
      await sleep(150);
      assert(
        syncHttpErrors.length === 0,
        `Switching to lab/integrations tab caused /api/workspace-sync error(s): ${syncHttpErrors.join(' | ')}`,
      );

      // 3. Open isolated incognito Device B (fresh browserContextId = separate localStorage & cookies)
      const versionInfo = await CDP.Version({ host: '127.0.0.1', port: cdpPort });
      const browserCdp = await CDP({ target: versionInfo.webSocketDebuggerUrl });
      let browserContextId = null;
      let targetBId = null;
      let cdpB = null;
      const deviceBErrors = [];

      const evalB = async (expression) => {
        const { result, exceptionDetails } = await cdpB.Runtime.evaluate({
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (exceptionDetails) {
          throw new Error(`Device B eval failed: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
        }
        return result?.value;
      };

      const readChips = async (evalFn) => evalFn(`(() => {
        const skip = new Set(${JSON.stringify([...SUB_PANE_SKIP])});
        const items = [...document.querySelectorAll('#indicator-chips [data-edit-indicator]')].map((b) => ({
          name: b.dataset.editIndicator,
          text: (b.textContent || '').trim(),
        }));
        return {
          all: items.map((i) => i.name),
          subs: items.map((i) => i.name).filter((n) => !skip.has(n)),
          byName: Object.fromEntries(items.map((i) => [i.name, i.text])),
        };
      })()`);

      try {
        const createdCtx = await browserCdp.Target.createBrowserContext();
        browserContextId = createdCtx.browserContextId;
        const createdTarget = await browserCdp.Target.createTarget({
          url: `${baseUrl}/`,
          browserContextId,
        });
        targetBId = createdTarget.targetId;
        cdpB = await CDP({ host: '127.0.0.1', port: cdpPort, target: targetBId });
        await Promise.all([cdpB.Page.enable(), cdpB.Runtime.enable(), cdpB.Network.enable()]);
        await cdpB.Emulation.setDeviceMetricsOverride({
          width: VIEWPORT.width,
          height: VIEWPORT.height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        let ignoreBAborts = false;
        cdpB.Runtime.exceptionThrown(({ exceptionDetails }) => {
          deviceBErrors.push(`pageerror: ${exceptionDetails?.exception?.description || exceptionDetails?.text}`);
        });
        cdpB.Runtime.consoleAPICalled(({ type, args }) => {
          if (type !== 'error') return;
          const text = (args || []).map((a) => a.value ?? a.description ?? '').join(' ').trim();
          if (ignoreBAborts && /ERR_ABORTED|Failed to fetch|Load failed/i.test(text)) return;
          deviceBErrors.push(`console.error: ${text}`);
        });

        const waitDeviceBReady = async () => {
          await waitFor(async () => evalB(`(() => {
            const canvases = [...document.querySelectorAll('#chart canvas')];
            const hasBig = canvases.some((c) => c.width > 300 && c.height > 150);
            const price = document.querySelector('#last-price')?.textContent?.trim() || '';
            return hasBig && price && price !== '—' && /[0-9]/.test(price);
          })()`), { timeoutMs: 15_000, label: 'Device B chart ready' });
          await sleep(220);
        };
        await waitDeviceBReady();

        // Put Device B on a DIFFERENT interval (4h vs Device A 1d) to ensure view diffs never block sync
        await evalB(`document.querySelector('#periods [data-interval="4h"]')?.click()`);
        await waitFor(async () => evalB(`document.querySelector('#periods [data-interval="4h"]')?.classList.contains('selected')`), {
          timeoutMs: 6000,
          label: 'Device B switched to 4h interval',
        });

        // 4. Device A adds RSI & MACD -> verify Device B receives both live over SSE (no reload)
        await clickSelector('#indicators-button');
        await waitFor(() => evalJs(`Boolean(document.querySelector('[data-indicator="RSI"]'))`), {
          label: 'Device A indicators modal open',
        });
        for (const ind of ['RSI', 'MACD']) {
          const active = await evalJs(`document.querySelector('[data-indicator="${ind}"]')?.classList.contains('active')`);
          if (!active) await clickSelector(`[data-indicator="${ind}"]`);
        }
        await clickSelector('#close-modal');
        await waitFor(() => evalJs(`!document.querySelector('#modal')?.open`), { label: 'Device A modal closed' });

        await waitFor(async () => {
          const b = await readChips(evalB);
          return b.all.includes('RSI') && b.all.includes('MACD');
        }, { timeoutMs: 8000, label: 'Device B live-synced RSI & MACD from Device A' });

        // 5. Device A reorders sub-pane RSI above VOL -> verify Device B live-reorders
        const rsiUpBtn = await evalJs(`(() => {
          const btn = document.querySelector('#indicator-chips [data-move-indicator="RSI"][data-move-dir="-1"]');
          if (!btn || btn.disabled) return null;
          const r = btn.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        assert(rsiUpBtn, 'Device A RSI move-up button missing/disabled');
        await mouseClick(rsiUpBtn.x, rsiUpBtn.y);

        await waitFor(async () => {
          const b = await readChips(evalB);
          return b.subs.indexOf('RSI') >= 0 && b.subs.indexOf('VOL') >= 0 && b.subs.indexOf('RSI') < b.subs.indexOf('VOL');
        }, { timeoutMs: 8000, label: 'Device B live-synced RSI before VOL sub-pane order' });

        // 6. Device A edits RSI param 14 -> 9 -> verify Device B live-updates RSI param
        await clickSelector('#indicator-chips [data-edit-indicator="RSI"]');
        await waitFor(() => evalJs(`Boolean(document.querySelector('#indicator-form input[name="param0"]'))`), {
          label: 'Device A RSI parameter modal open',
        });
        await evalJs(`(() => {
          const input = document.querySelector('#indicator-form input[name="param0"]');
          input.value = '9';
          document.querySelector('#indicator-form').requestSubmit();
        })()`);
        await waitFor(() => evalJs(`!document.querySelector('#modal')?.open`), { label: 'Device A param modal closed' });

        await waitFor(async () => {
          const b = await readChips(evalB);
          return /\b9\b/.test(b.byName.RSI || '');
        }, { timeoutMs: 8000, label: 'Device B live-synced RSI param=9' });

        // 7. Reload Device B -> verify fresh boot keeps synced indicators/order/params (no charts.sqlite clobber!)
        ignoreBAborts = true;
        await cdpB.Page.reload();
        await waitDeviceBReady();
        ignoreBAborts = false;

        const bAfterReload = await readChips(evalB);
        assert(
          bAfterReload.all.includes('EMA') && bAfterReload.all.includes('RSI') && bAfterReload.all.includes('VOL') && bAfterReload.all.includes('MACD'),
          `Device B reload lost synced indicators: ${bAfterReload.all.join(',')}`,
        );
        assert(
          bAfterReload.subs.indexOf('RSI') < bAfterReload.subs.indexOf('VOL'),
          `Device B reload lost sub-pane order: ${bAfterReload.subs.join(',')}`,
        );
        assert(
          /\b9\b/.test(bAfterReload.byName.RSI || ''),
          `Device B reload lost RSI param 9: got "${bAfterReload.byName.RSI}"`,
        );

        // 8. Bidirectional sync: Device B removes MACD -> Device A removes MACD live
        await evalB(`document.querySelector('#indicator-chips [data-remove-indicator="MACD"]')?.click()`);
        await waitFor(async () => {
          const a = await readChips(evalJs);
          return !a.all.includes('MACD');
        }, { timeoutMs: 8000, label: 'Device A live-synced MACD removal from Device B' });

        assert(deviceBErrors.length === 0, `Device B JS error(s): ${deviceBErrors.join(' | ')}`);
        assert(syncHttpErrors.length === 0, `/api/workspace-sync HTTP error(s): ${syncHttpErrors.join(' | ')}`);
      } finally {
        try { if (cdpB) await cdpB.close(); } catch { /* ignore */ }
        try { if (targetBId) await browserCdp.Target.closeTarget({ targetId: targetBId }); } catch { /* ignore */ }
        try { if (browserContextId) await browserCdp.Target.disposeBrowserContext({ browserContextId }); } catch { /* ignore */ }
        try { await browserCdp.close(); } catch { /* ignore */ }
      }

      return 'Device A ↔ isolated Device B live-synced add/reorder/param/remove & reload (0 conflicts, 0 400s)';
    });

    // =========================================================================
    // (H) Unified 6-Theory Portfolio AI + User Drawing Audit + Decision Workbench
    // =========================================================================
    await runSection('H. Unified 6-theory Portfolio AI, drawing audit & Decision Workbench', async () => {
      // 1. Direct API contract checks: /api/workbench/health, /api/news/equation, /api/news/equation/events, /api/workbench/decision
      const healthRes = await fetch(`${baseUrl}/api/workbench/health`);
      assert(healthRes.ok, `GET /api/workbench/health failed (${healthRes.status})`);
      const healthJson = await healthRes.json();
      const services = Array.isArray(healthJson.services) ? healthJson.services
        : Array.isArray(healthJson.adapters) ? healthJson.adapters : [];
      assert(services.length >= 6, `Expected >=6 workbench adapters in health, got ${services.length}`);
      assert(
        services.some((s) => (s.id || s.name) === 'equation_news'),
        `Expected equation_news adapter in /api/workbench/health (got ${services.map((s) => s.id || s.name).join(',')})`,
      );

      // Offline-seeded Equation News REST endpoint
      const eqnRes = await fetch(`${baseUrl}/api/news/equation?symbol=${encodeURIComponent(SYMBOL)}&limit=10`);
      assert(eqnRes.ok, `GET /api/news/equation failed (${eqnRes.status})`);
      const eqnJson = await eqnRes.json();
      assert(eqnJson.ok === true && Array.isArray(eqnJson.items) && eqnJson.items.length >= 1, 'Expected seeded BTC item from /api/news/equation');
      assert(
        eqnJson.items.some((item) => item.no === 90001 && /比特币现货 ETF/.test(item.titleZh || item.title || '')),
        `Seeded BTC Equation News headline missing: ${JSON.stringify(eqnJson.items.slice(0, 2))}`,
      );

      // Offline-seeded Equation News SSE endpoint streams immediate `event: snapshot`
      const sseAbort = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/news/equation/events?limit=2`, { signal: sseAbort.signal });
      assert(sseRes.ok, `GET /api/news/equation/events failed (${sseRes.status})`);
      const sseReader = sseRes.body.getReader();
      let sseChunkText = '';
      try {
        const firstRead = await Promise.race([
          sseReader.read(),
          sleep(4000).then(() => ({ timeout: true })),
        ]);
        assert(!firstRead.timeout && firstRead.value, 'Timed out waiting for Equation News SSE snapshot');
        sseChunkText = new TextDecoder().decode(firstRead.value);
      } finally {
        sseAbort.abort();
        await sseReader.cancel().catch(() => {});
      }
      assert(sseChunkText.includes('event: snapshot'), `Expected SSE event: snapshot, got: ${sseChunkText.slice(0, 120)}`);

      // Ensure Device A is cleanly back on 1d interval with candles loaded (avoid race with Section G's 4h switch)
      await clickSelector('#periods [data-interval="1d"]');
      await waitFor(async () => {
        const ui1d = await evalJs(`(() => {
          const btn = document.querySelector('#periods [data-interval="1d"]');
          const label = document.querySelector('#interval-label')?.textContent?.trim();
          const price = document.querySelector('#last-price')?.textContent?.trim() || '';
          return Boolean(btn?.classList.contains('selected') && label === '1D' && price && price !== '—' && /[0-9]/.test(price));
        })()`);
        if (!ui1d) return false;
        const st = await getChartRoomState();
        return !st.interval || st.interval === '1d';
      }, { timeoutMs: 8000, label: 'Device A cleanly settled on 1d interval' });
      await sleep(150);

      // Draw a horizontal level + a longPosition on the chart so both Portfolio AI & Decision Workbench audit real drawings
      await setMagnetMode('normal');
      await clearAllDrawings();
      const box = await getCandlePaneBox();
      await selectTool('horizontalStraightLine');
      await mouseClick(box.left + box.width * 0.42, box.top + box.height * 0.36);
      await waitFor(async () => (await getSavedDrawings()).some((d) => d.name === 'horizontalStraightLine'), {
        timeoutMs: 5000,
        label: 'horizontalStraightLine created for TA audit',
      });
      await selectTool('longPosition');
      await mouseClick(box.left + box.width * 0.48, box.top + box.height * 0.52);
      const userDrawings = await waitFor(async () => {
        const list = await getSavedDrawings();
        return list.some((d) => d.name === 'longPosition') && list.length >= 2 ? list : null;
      }, { timeoutMs: 5000, label: 'longPosition created for TA audit' });

      const decisionRes = await fetch(`${baseUrl}/api/workbench/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: SYMBOL,
          interval: INTERVAL,
          drawings: userDrawings,
        }),
      });
      const decisionText = await decisionRes.text();
      assert(decisionRes.ok, `POST /api/workbench/decision failed (${decisionRes.status}): ${decisionText}`);
      const decisionJson = JSON.parse(decisionText);
      assert(decisionJson.canonical === 'CRYPTO:BTC', `Expected canonical CRYPTO:BTC, got ${decisionJson.canonical}`);
      assert(typeof decisionJson.grade === 'string' && decisionJson.grade.length > 0, 'Missing decision grade');
      const pillars = Array.isArray(decisionJson.pillars) ? decisionJson.pillars : [];
      assert(pillars.some((p) => p.pillar === 'technical' || p.id === 'technical'), 'Missing technical pillar in decision');
      const apiAuditItems = decisionJson.drawingAudit?.items || decisionJson.drawingAudit?.drawings || [];
      assert(apiAuditItems.length >= 2, `Expected >=2 audited drawings from API, got ${apiAuditItems.length}`);

      // Verify #agent-methods exposes the new SMC layer button
      const hasSmcBtn = await evalJs(`Boolean(document.querySelector('#agent-methods [data-study="smc"]'))`);
      assert(hasSmcBtn, 'Missing SMC button in #agent-methods');

      // Deselect any freshly drawn overlay BEFORE opening 仓位 AI panel (Escape closes the panel once open)
      await pressKey('Escape');
      await sleep(50);

      // 2. Open floating 仓位 AI panel -> verify all 6 perspective pills, confluence card, drawing audit & chart overlay
      const panelHidden = await evalJs(`Boolean(document.querySelector('#portfolio-ai-panel')?.hidden)`);
      if (panelHidden) {
        await clickSelector('#portfolio-ai-toggle');
      }
      await waitFor(() => evalJs(`!document.querySelector('#portfolio-ai-panel')?.hidden`), {
        timeoutMs: 6000,
        label: 'portfolio AI panel open',
      });

      const methodIds = await evalJs(`[...document.querySelectorAll('[data-portfolio-method]')].map((b) => b.dataset.portfolioMethod)`);
      for (const expectedMethod of ['all', 'trend', 'wyckoff', 'chan', 'wave', 'smc']) {
        assert(methodIds.includes(expectedMethod), `Missing perspective pill "${expectedMethod}" (got ${methodIds.join(',')})`);
      }

      // Verify confluence card, clickable user drawing audit & fresh Equation News ticker render
      await waitFor(() => evalJs(`(() => {
        const conf = document.querySelector('#portfolio-ai-confluence');
        const audit = document.querySelector('#portfolio-ai-drawing-audit');
        const studies = document.querySelector('#portfolio-ai-studies');
        const ticker = document.querySelector('#portfolio-ai-eqn-ticker');
        return Boolean(conf && !conf.hidden && conf.textContent.trim().length > 10
          && audit && !audit.hidden && audit.querySelectorAll('button, .portfolio-audit-card').length >= 1
          && studies && studies.children.length >= 1
          && ticker && !ticker.hidden && /比特币现货 ETF/.test(ticker.textContent || ''));
      })()`), { timeoutMs: 8000, label: 'Portfolio AI confluence + drawing audit + studies + Equation News ticker rendered' });

      // Click through SMC, Chan, Wyckoff, Wave, All pills cleanly
      for (const m of ['smc', 'chan', 'wyckoff', 'wave', 'all']) {
        await clickSelector(`[data-portfolio-method="${m}"]`);
        await sleep(50);
        const selected = await evalJs(`document.querySelector('[data-portfolio-method="${m}"]')?.getAttribute('aria-selected')`);
        assert(selected === 'true', `Perspective pill "${m}" did not become aria-selected="true"`);
      }

      // Click a drawing audit item -> verifies onFocusDrawing selects the drawing on chart
      await evalJs(`document.querySelector('#portfolio-ai-drawing-audit button, #portfolio-ai-drawing-audit [data-focus-drawing]')?.click()`);
      await waitFor(() => evalJs(`!document.querySelector('#drawing-selection')?.classList.contains('hidden')`), {
        timeoutMs: 4000,
        label: 'onFocusDrawing selected drawing from Portfolio AI audit card',
      });

      // Toggle 图上叠加 (#portfolio-ai-overlay-toggle) ON then OFF
      await clickSelector('#portfolio-ai-overlay-toggle');
      await waitFor(() => evalJs(`document.querySelector('#portfolio-ai-overlay-toggle')?.getAttribute('aria-pressed') === 'true'`), {
        timeoutMs: 3000,
        label: 'Portfolio AI chart overlay toggled ON',
      });
      await clickSelector('#portfolio-ai-overlay-toggle');
      await waitFor(() => evalJs(`document.querySelector('#portfolio-ai-overlay-toggle')?.getAttribute('aria-pressed') === 'false'`), {
        timeoutMs: 3000,
        label: 'Portfolio AI chart overlay toggled OFF',
      });

      await clickSelector('#portfolio-ai-close');
      await waitFor(() => evalJs(`Boolean(document.querySelector('#portfolio-ai-panel')?.hidden)`), {
        timeoutMs: 3000,
        label: 'Portfolio AI panel closed',
      });

      // 3. Open bottom #research-dock -> 市场研究 -> 决策工作台 UI
      const dockOpen = await evalJs(`Boolean(document.querySelector('#research-dock')?.classList.contains('body-open'))`);
      if (!dockOpen) {
        await clickSelector('#hide-research');
        await waitFor(() => evalJs(`Boolean(document.querySelector('#research-dock')?.classList.contains('body-open'))`), {
          timeoutMs: 4000,
          label: 'research dock expanded',
        });
      }
      await clickSelector('.panel-tabs [data-tab="lab"]');
      await waitFor(() => evalJs(`Boolean(document.querySelector('.dw-shell .dw-grade-badge') && document.querySelectorAll('.dw-pillar-card').length >= 3)`), {
        timeoutMs: 10_000,
        label: 'Decision Workbench grade + pillar cards rendered',
      });

      // Verify drawing audit cards rendered inside Decision Workbench too
      const dwAuditCount = await evalJs(`document.querySelectorAll('#dw-drawing-audit-block [data-focus-drawing]').length`);
      assert(dwAuditCount >= 2, `Expected >=2 drawing audit cards in Decision Workbench, got ${dwAuditCount}`);

      // Toggle Decision Workbench chart levels overlay ON then OFF
      await evalJs(`document.querySelector('.dw-bar [data-dw-overlay]')?.click()`);
      await waitFor(() => evalJs(`document.querySelector('.dw-bar [data-dw-overlay]')?.getAttribute('aria-pressed') === 'true'`), {
        timeoutMs: 3000,
        label: 'Decision Workbench overlay toggled ON',
      });
      await evalJs(`document.querySelector('.dw-bar [data-dw-overlay]')?.click()`);
      await waitFor(() => evalJs(`document.querySelector('.dw-bar [data-dw-overlay]')?.getAttribute('aria-pressed') === 'false'`), {
        timeoutMs: 3000,
        label: 'Decision Workbench overlay toggled OFF',
      });

      // 3b. Switch to 新闻与情绪 (Equation News stream) -> verify seeded BTC card, scope toggle & channel group filter
      await clickSelector('.market-workbench [data-workbench="news"]');
      await waitFor(() => evalJs(`(() => {
        const feed = document.querySelector('.eqn-feed');
        return Boolean(feed && /比特币现货 ETF/.test(feed.textContent || ''));
      })()`), { timeoutMs: 8000, label: 'Equation News BTC headline rendered in 新闻与情绪' });

      // Switch scope to 全部快讯 -> verify all 3 seeded headlines appear, then filter by tradfi channel group
      await clickSelector('[data-eqn-scope="all"]');
      await waitFor(() => evalJs(`(() => {
        const text = document.querySelector('.eqn-feed')?.textContent || '';
        return text.includes('比特币现货 ETF') && text.includes('美联储官员') && text.includes('ETH 永续');
      })()`), { timeoutMs: 5000, label: 'Equation News scope=all shows all 3 seeded items' });

      await clickSelector('[data-eqn-group="tradfi"]');
      await waitFor(() => evalJs(`(() => {
        const text = document.querySelector('.eqn-feed')?.textContent || '';
        return text.includes('美联储官员') && !text.includes('ETH 永续');
      })()`), { timeoutMs: 5000, label: 'Equation News channelGroup=tradfi filters feed cleanly' });

      // 4. Switch to 外部接入 -> 工作台服务 health table (incl. equation_news) + URL config form
      await clickSelector('.panel-tabs [data-tab="integrations"]');
      await waitFor(() => evalJs(`Boolean(
        document.querySelector('.dw-url-form input[name="equationNewsWsUrl"]')
        && document.querySelector('.dw-url-form input[name="equationNewsRestUrl"]')
        && document.querySelectorAll('.dw-dot').length >= 6
        && /方程式/.test(document.querySelector('#panel-content')?.textContent || '')
      )`), {
        timeoutMs: 8000,
        label: 'Integrations workbench health table (incl. equation_news) + URL form rendered',
      });

      // Clean up UI state
      await clickSelector('#hide-research');
      await clearAllDrawings();

      return `6 pills + drawing audit (${dwAuditCount} cards) + Equation News (REST/SSE/ticker/filters) + Decision Workbench (${decisionJson.grade}, ${services.length} services)`;
    });

    // =========================================================================
    // (I) Shift-Ruler in Blank Space, Right-Click Horizontal Line,
    //     Click-Drawing Touch Alerts & 1:1 Smooth Pan/Zoom
    // =========================================================================
    await runSection('I. Blank-space Shift-ruler, right-click H-line, drawing touch alert & 1:1 pan/zoom', async () => {
      await setMagnetMode('normal');
      await clearAllDrawings();
      await clickSelector('#fit-button');
      await sleep(160);
      const box = await getCandlePaneBox();
      const px = (fx) => box.left + box.width * fx;
      const py = (fy) => box.top + box.height * fy;

      // 1. Pan chart strongly left so right half of canvas is future blank K-line space (beyond last bar index 259)
      for (let i = 0; i < 4; i += 1) {
        await mouseDrag(px(0.82), py(0.50), px(0.18), py(0.50), { steps: 10, stepDelayMs: 12, settleMs: 60 });
      }
      await sleep(120);

      // Tap Shift solo -> verify #measure-hint arms -> place BOTH P1 and P2 in right blank space
      await pressKey('Shift');
      await waitFor(() => evalJs(`Boolean(document.querySelector('#measure-hint') && !document.querySelector('#measure-hint').classList.contains('hidden'))`), {
        timeoutMs: 4000,
        label: 'Shift-tap armed #measure-hint',
      });
      await mouseClick(px(0.62), py(0.32));
      await mouseMove(px(0.84), py(0.58));
      await sleep(50);
      await mouseClick(px(0.84), py(0.58));

      const measureMeta = await waitFor(() => evalJs(`(() => {
        const host = document.querySelector('#chart');
        if (!host || host.dataset.shiftMeasure !== '1') return null;
        const s = (host.dataset.measureStart || '').split('|').map(Number);
        const e = (host.dataset.measureEnd || '').split('|').map(Number);
        if (s.length < 2 || e.length < 2 || !s.every(Number.isFinite) || !e.every(Number.isFinite)) return null;
        return { startIdx: s[0], startVal: s[1], endIdx: e[0], endVal: e[1] };
      })()`), { timeoutMs: 4000, label: 'Shift-ruler dataset.measureStart/End in blank space' });

      assert(
        measureMeta.startIdx >= 260 && measureMeta.endIdx > measureMeta.startIdx + 3,
        `Shift-ruler clamped to candle boundary instead of blank space: ${JSON.stringify(measureMeta)}`,
      );
      assert(
        Math.abs(measureMeta.endVal - measureMeta.startVal) > 10,
        `Shift-ruler collapsed price delta in blank space: ${JSON.stringify(measureMeta)}`,
      );

      // Dismiss Shift-ruler & return to normal viewport
      await pressKey('Escape');
      await clickSelector('#fit-button');
      await sleep(160);

      // 2. Right-click chart canvas -> click "在 {price} 画水平线" ([data-chart-action="draw-hline"])
      await mouseClick(px(0.46), py(0.42), { button: 'right', settleMs: 80 });
      await waitFor(() => evalJs(`Boolean(document.querySelector('.chart-context-menu [data-chart-action="draw-hline"]'))`), {
        timeoutMs: 4000,
        label: 'right-click chart context menu with draw-hline',
      });
      await clickSelector('.chart-context-menu [data-chart-action="draw-hline"]');

      const hline = await waitFor(async () => (await getSavedDrawings()).find((d) => d.name === 'horizontalStraightLine'), {
        timeoutMs: 5000,
        label: 'horizontalStraightLine created via right-click menu',
      });
      await waitFor(() => evalJs(`(() => {
        const bar = document.querySelector('#drawing-selection');
        const btn = document.querySelector('#drawing-alert');
        return Boolean(bar && !bar.classList.contains('hidden') && btn && !btn.classList.contains('hidden'));
      })()`), { timeoutMs: 4000, label: '#drawing-selection + #drawing-alert visible on right-clicked H-line' });

      // 3. Click #drawing-alert bell -> create K-line touch alert -> verify .has-alert badge, persistence & Alerts drawer
      await clickSelector('#drawing-alert');
      await waitFor(() => evalJs(`Boolean(document.querySelector('#drawing-alert-form'))`), {
        timeoutMs: 4000,
        label: '#drawing-alert-form modal open',
      });
      await evalJs(`(() => {
        const form = document.querySelector('#drawing-alert-form');
        const msg = form.querySelector('input[name="message"]');
        if (msg) msg.value = 'CI K线触碰测试';
        form.requestSubmit();
      })()`);
      await waitFor(() => evalJs(`!document.querySelector('#modal')?.open`), {
        timeoutMs: 4000,
        label: '#drawing-alert-form modal closed after submit',
      });
      await waitFor(() => evalJs(`Boolean(document.querySelector('#drawing-alert')?.classList.contains('has-alert'))`), {
        timeoutMs: 4000,
        label: '#drawing-alert shows .has-alert active badge',
      });

      // Verify persisted drawing alert via /api/workspace-sync (or /api/state)
      const persistedAlert = await waitFor(async () => {
        const syncRes = await fetch(`${baseUrl}/api/workspace-sync`);
        const syncJson = syncRes.ok ? await syncRes.json() : null;
        const st = await getWorkspaceState();
        const alerts = Array.isArray(syncJson?.fields?.alerts) ? syncJson.fields.alerts
          : Array.isArray(st?.alerts) ? st.alerts : [];
        return alerts.find((a) => a && a.kind === 'drawing' && a.drawingId === hline.id && a.condition === 'touch') || null;
      }, { timeoutMs: 6000, label: 'drawing touch alert persisted to server' });
      assert(persistedAlert.message === 'CI K线触碰测试', `Unexpected drawing alert message: ${persistedAlert.message}`);

      // Verify Alerts drawer displays the drawing touch alert row
      await clickSelector('#sidebar-alerts');
      await waitFor(() => evalJs(`(() => {
        const list = document.querySelector('#alerts-pane-list');
        return Boolean(list && /CI K线触碰测试|水平线|触碰/.test(list.textContent || ''));
      })()`), { timeoutMs: 4000, label: 'drawing alert row visible in Alerts drawer' });

      // 4. Smooth 1:1 pan & wheel zoom sweep (0 JS errors, 0 API 5xx)
      for (let i = 0; i < 8; i += 1) {
        await mouseWheel(px(0.50), py(0.50), i < 4 ? -160 : 160);
        await sleep(16);
      }
      await mouseDrag(px(0.62), py(0.50), px(0.38), py(0.50), { steps: 10, stepDelayMs: 12, settleMs: 60 });
      await clickSelector('#fit-button');

      // Clean up temporary drawing & restore Objects panel
      await ensureObjectsPanelOpen();
      await clearAllDrawings();

      return `blank Shift-ruler (bar ${measureMeta.startIdx}→${measureMeta.endIdx}), right-click H-line, #drawing-alert touch alert & 1:1 pan/zoom verified`;
    });

    // =========================================================================
    // (J) Independent Multi-Symbol Dual-Chart (secondarySymbol, Right-Pane Legend/
    //     Watermark/Drawings, Active Pane Focus & Watchlist Targeting)
    // =========================================================================
    await runSection('J. Independent multi-symbol dual-chart (legend, drawings, pane focus & sync)', async () => {
      await setMagnetMode('normal');
      await clearAllDrawings();

      // 1. Create a saved horizontal line on BTCUSDT 1d so the right dual-chart pane mirrors it
      const box = await getCandlePaneBox();
      await selectTool('horizontalStraightLine');
      await mouseClick(box.left + box.width * 0.45, box.top + box.height * 0.42);
      await waitFor(async () => (await getSavedDrawings()).some((d) => d.name === 'horizontalStraightLine'), {
        timeoutMs: 5000,
        label: 'BTCUSDT H-line created for dual-chart mirror test',
      });

      // 2. Toggle dual-chart mode ON
      await clickSelector('#layout-button');
      await waitFor(() => evalJs(`(() => {
        const area = document.querySelector('#chart-area');
        const sec = document.querySelector('#chart-secondary');
        const legend = document.querySelector('#secondary-controls.secondary-legend, .secondary-legend');
        const price = document.querySelector('#secondary-price')?.textContent?.trim() || '';
        const ohlc = document.querySelector('#secondary-ohlc')?.textContent?.trim() || '';
        const wm = document.querySelector('#secondary-watermark')?.textContent?.trim() || '';
        const mark = document.querySelector('#secondary-symbol-button .symbol-mark');
        const count = Number(sec?.dataset?.drawingCount || 0);
        return Boolean(
          area?.classList.contains('dual')
          && sec && !sec.classList.contains('hidden')
          && legend && mark
          && /[0-9]/.test(price)
          && /[0-9]/.test(ohlc)
          && wm.includes('BTCUSDT')
          && count >= 1
        );
      })()`), {
        timeoutMs: 10_000,
        label: 'dual-chart right pane legend, icon, price/OHLC, watermark & mirrored drawing',
      });

      // 3. Focus the right pane by clicking inside #chart-secondary -> verify .pane-focused
      const secBox = await evalJs(`(() => {
        const r = document.querySelector('#chart-secondary').getBoundingClientRect();
        return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.55 };
      })()`);
      await mouseClick(secBox.x, secBox.y);
      await waitFor(() => evalJs(`Boolean(document.querySelector('#chart-secondary')?.classList.contains('pane-focused'))`), {
        timeoutMs: 4000,
        label: '#chart-secondary focused (.pane-focused)',
      });

      // 4. Open Watchlist sidebar and click ETHUSDT -> Left stays BTCUSDT, Right switches independently to ETHUSDT
      await clickSelector('#sidebar-watchlist');
      const ethRowPos = await waitFor(() => evalJs(`(() => {
        const rows = [...document.querySelectorAll('#watchlist .watch-row')];
        const ethRow = rows.find((r) => (r.textContent || '').includes('ETHUSDT'));
        if (!ethRow) return null;
        const r = ethRow.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? { x: r.left + r.width * 0.35, y: r.top + r.height * 0.5 } : null;
      })()`), { timeoutMs: 5000, label: 'ETHUSDT row visible in watchlist' });
      await mouseClick(ethRowPos.x, ethRowPos.y);

      await waitFor(() => evalJs(`(() => {
        const leftSym = document.querySelector('#symbol-label')?.textContent?.trim() || '';
        const rightBtn = document.querySelector('#secondary-symbol-button')?.textContent?.trim() || '';
        const rightWm = document.querySelector('#secondary-watermark')?.textContent?.trim() || '';
        const linkBtn = document.querySelector('#secondary-link-button')?.textContent?.trim() || '';
        const rightPrice = document.querySelector('#secondary-price')?.textContent?.trim() || '';
        const secSel = [...document.querySelectorAll('#watchlist .watch-row.secondary-selected')]
          .some((r) => (r.textContent || '').includes('ETHUSDT'));
        return Boolean(
          leftSym.includes('BTCUSDT')
          && rightBtn.includes('ETHUSDT')
          && rightWm.includes('ETHUSDT')
          && linkBtn === '独立'
          && /[0-9]/.test(rightPrice)
          && secSel
        );
      })()`), {
        timeoutMs: 8000,
        label: 'Right pane switched independently to ETHUSDT while Left stayed BTCUSDT',
      });

      // 5. Verify secondarySymbol='ETHUSDT' persisted in /api/workspace-sync (or /api/state)
      await waitFor(async () => {
        const syncRes = await fetch(`${baseUrl}/api/workspace-sync`);
        const syncJson = syncRes.ok ? await syncRes.json() : null;
        if (syncJson?.fields?.secondarySymbol === 'ETHUSDT') return true;
        const st = await getWorkspaceState();
        return st?.secondarySymbol === 'ETHUSDT';
      }, { timeoutMs: 6000, label: 'secondarySymbol=ETHUSDT persisted to server' });

      // 6. Close dual mode cleanly via #secondary-close & clean up drawings
      await clickSelector('#secondary-close');
      await waitFor(() => evalJs(`Boolean(document.querySelector('#chart-secondary')?.classList.contains('hidden') && !document.querySelector('#chart-area')?.classList.contains('dual'))`), {
        timeoutMs: 5000,
        label: 'dual-chart closed via #secondary-close',
      });

      await ensureObjectsPanelOpen();
      await clearAllDrawings();

      return 'Right .secondary-legend/icon/OHLC/watermark + mirrored drawing + independent ETHUSDT focus & sync verified';
    });

    // =========================================================================
    // (K) Forward-Adjust (`复权`) Toggle & `/api/candles?adjust=forward|none`
    // =========================================================================
    await runSection('K. Forward-adjust (`复权`) toggle & /api/candles?adjust=forward|none', async () => {
      // 1. Direct API contract checks
      for (const mode of ['forward', 'none']) {
        const res = await fetch(`${baseUrl}/api/candles?symbol=${encodeURIComponent(SYMBOL)}&interval=${INTERVAL}&adjust=${mode}`);
        assert(res.ok, `GET /api/candles?adjust=${mode} failed (${res.status})`);
        const json = await res.json();
        assert(json.meta?.adjustMode === mode, `Expected meta.adjustMode="${mode}", got "${json.meta?.adjustMode}"`);
        assert(Array.isArray(json.candles) && json.candles.length > 0, `Expected non-empty candles for adjust=${mode}`);
      }

      // 2. Track live /api/candles requests issued by clicking #adjust-toggle
      const candleRequests = [];
      Network.requestWillBeSent(({ request }) => {
        if (request?.url?.includes('/api/candles')) {
          candleRequests.push(request.url);
        }
      });

      const initialAdjust = await evalJs(`(() => {
        const btn = document.querySelector('#adjust-toggle');
        if (!btn) return null;
        return {
          pressed: btn.getAttribute('aria-pressed'),
          adjust: btn.dataset.adjust,
          active: btn.classList.contains('active'),
        };
      })()`);
      assert(
        initialAdjust && initialAdjust.pressed === 'true' && initialAdjust.adjust === 'forward' && initialAdjust.active,
        `#adjust-toggle should default to forward/active, got ${JSON.stringify(initialAdjust)}`,
      );

      // Toggle OFF -> adjust=none
      const beforeOff = candleRequests.length;
      await clickSelector('#adjust-toggle');
      await waitFor(() => evalJs(`(() => {
        const btn = document.querySelector('#adjust-toggle');
        return Boolean(btn && btn.getAttribute('aria-pressed') === 'false' && btn.dataset.adjust === 'none' && !btn.classList.contains('active'));
      })()`), { timeoutMs: 4000, label: '#adjust-toggle switched to none' });
      await waitFor(
        () => candleRequests.slice(beforeOff).some((u) => u.includes('adjust=none')),
        { timeoutMs: 5000, label: 'browser requested /api/candles with adjust=none' },
      );
      await waitChartReady();

      // Toggle back ON -> adjust=forward
      const beforeOn = candleRequests.length;
      await clickSelector('#adjust-toggle');
      await waitFor(() => evalJs(`(() => {
        const btn = document.querySelector('#adjust-toggle');
        return Boolean(btn && btn.getAttribute('aria-pressed') === 'true' && btn.dataset.adjust === 'forward' && btn.classList.contains('active'));
      })()`), { timeoutMs: 4000, label: '#adjust-toggle restored to forward' });
      await waitFor(
        () => candleRequests.slice(beforeOn).some((u) => u.includes('adjust=forward')),
        { timeoutMs: 5000, label: 'browser requested /api/candles with adjust=forward' },
      );
      await waitChartReady();

      return 'API adjust=forward|none + #adjust-toggle UI/network round-trip verified';
    });

    const failed = sectionResults.filter((s) => !s.ok);
    const totalPassed = sectionResults.length - failed.length;
    console.log(`\n[E2E] Summary: ${totalPassed}/${sectionResults.length} sections passed, ${jsErrors.length} JS error(s), ${apiErrors.length} API 5xx`);
    if (failed.length > 0 || jsErrors.length > 0 || apiErrors.length > 0) {
      if (jsErrors.length) console.error('[E2E] JS errors:\n  ' + jsErrors.join('\n  '));
      if (apiErrors.length) console.error('[E2E] API errors:\n  ' + apiErrors.join('\n  '));
      throw new Error(`E2E backtest failed (${failed.length} section failure(s))`);
    }
  } catch (error) {
    if (serverLogs.length && /Timed out waiting for server/i.test(error.message)) {
      console.error('[E2E] Server logs:\n' + serverLogs.join(''));
    }
    throw error;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }
}

try {
  await runE2eSuite();
  process.exit(0);
} catch (error) {
  console.error(`[E2E] FAILED: ${error?.message || error}`);
  process.exit(1);
}
