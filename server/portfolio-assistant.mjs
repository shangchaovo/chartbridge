// 只转发到固定的本机 dashboard；不转发 Cookie、Authorization 或外部 URL。
import http from 'node:http';
import { MAX_AGE_MS, portfolioSnapshot } from '../src/portfolio-snapshot.js';

const MAX_CHARTS = 96;

export function portfolioTarget(path, params = new URLSearchParams()) {
  if (!['chart', 'chat'].includes(path)) throw Object.assign(new Error('不支持的仓位助理操作。'), { status: 404 });
  const target = new URL(`http://127.0.0.1:8791/api/assistant/${path}`);
  for (const key of ['acct', 'symbol', 'chart_only', 'job_id']) if (params.has(key)) target.searchParams.set(key, params.get(key));
  return target;
}

export async function forwardPortfolio(path, { params, method = 'GET', value, request = http.request } = {}) {
  const target = portfolioTarget(path, params);
  if ((path === 'chart' && method !== 'GET') || (path === 'chat' && method !== 'POST')) {
    return { status: 405, body: { error: '请求方法不支持。' } };
  }
  const data = method === 'POST' ? JSON.stringify(value) : null;
  if (data && Buffer.byteLength(data) > 24000) return { status: 413, body: { error: '问题过长。' } };
  return new Promise(resolve => {
    let timer;
    const finish = result => { clearTimeout(timer); resolve(result); };
    const interrupted = () => finish({ status: 503, body: { error: '本机 8791 dashboard 连接中断。' } });
    const req = request(target, { method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, res => {
      const parts = []; let size = 0;
      res.on('data', chunk => { size += chunk.length; if (size > 2_000_000) { finish({ status: 502, body: { error: '助理响应过大。' } }); res.destroy(); } else parts.push(chunk); });
      res.on('end', () => {
        const retry = res.headers?.['retry-after'];
        const retryAfterMs = /^\d+$/.test(retry || '') ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - Date.now()) || 0;
        try { finish({ status: res.statusCode, body: JSON.parse(Buffer.concat(parts).toString('utf8')), retryAfterMs }); }
        catch { finish({ status: 502, body: { error: 'dashboard 助理响应无效。' } }); }
      });
      res.on('aborted', interrupted);
      res.on('error', interrupted);
    });
    timer = setTimeout(() => { interrupted(); req.destroy(); }, 12000);
    timer.unref();
    req.on('error', interrupted);
    req.end(data);
  });
}

// 工作区数据只在通过账户访问检查后读取。内存按账户和品种隔离，历史记录沿用 8791 的原始采样时间。
export function createPortfolioBridge({ forward = forwardPortfolio, now = Date.now } = {}) {
  const charts = new Map();

  function failure(entry) {
    const time = now(), cached = entry.good && time < entry.expiresAt;
    const bridge = { state: cached ? 'cached' : 'unavailable', receivedAt: cached ? entry.receivedAt : null,
      retryAfterMs: Math.max(0, entry.retryAt - time), message: entry.failure };
    if (cached) return { status: 200, body: { ...entry.good, bridge } };
    return { status: entry.status, body: { code: 'PORTFOLIO_UNAVAILABLE', error: entry.failure, bridge } };
  }

  async function load(entry, options, acct, symbol) {
    let result;
    try { result = await forward('chart', options); }
    catch { result = { status: 503, body: { error: '本机 8791 dashboard 连接中断。' } }; }
    const {body} = result;
    if (result.status === 200 && body?.ok === true && body.acct === acct && body.symbol === symbol &&
        Array.isArray(body.positions) && Array.isArray(body.held_symbols) && Array.isArray(body.jobs) && body.model) {
      const receivedAt = now();
      entry.failures = 0; entry.retryAt = 0;
      const {stamp,usable} = portfolioSnapshot(body,receivedAt);
      if (entry.good && receivedAt < entry.expiresAt) {
        // 问答与模型状态不依赖持仓采样时刻。
        entry.good = {...entry.good,model:body.model,jobs:body.jobs};
        if (usable && stamp < entry.sampleAt) return {status:200,body:{...entry.good,
          bridge:{state:'cached',receivedAt:entry.receivedAt,retryAfterMs:0,message:'上游返回较早的仓位记录，显示最近已确认的快照。'}}};
      }
      if (usable && receivedAt < stamp + MAX_AGE_MS) {
        entry.good = body; entry.receivedAt = receivedAt; entry.sampleAt = stamp;
        entry.expiresAt = Math.min(receivedAt,stamp) + MAX_AGE_MS;
        clearTimeout(entry.expire);
        entry.expire = setTimeout(() => { entry.good = null; }, entry.expiresAt - receivedAt);
        entry.expire.unref();
      }
      return { status: 200, body: { ...body, bridge: { state:'live', receivedAt, retryAfterMs:0 } } };
    }
    if (result.status >= 400 && result.status < 500 && ![408,429].includes(result.status)) {
      clearTimeout(entry.expire); entry.good = null; entry.retryAt = 0; entry.failures = 0;
      return result;
    }
    entry.failures++;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(5, entry.failures - 1));
    entry.retryAt = now() + Math.max(delay, Number.isFinite(result.retryAfterMs) ? result.retryAfterMs : 0);
    entry.status = result.status >= 400 ? result.status : 502;
    entry.failure = result.status === 200 ? '8791 返回的账户、交易对或快照格式不匹配。' : '暂时无法读取本机 8791 dashboard，正在重连。';
    return failure(entry);
  }

  return async (path, options = {}) => {
    // 模型提问由 dashboard 队列按 request_id 去重；桥接层不会自动重发 POST。
    if (path !== 'chart' || (options.method && options.method !== 'GET')) return forward(path, options);
    const params = options.params, acct = params?.get('acct') || 'main', symbol = params?.get('symbol') || '';
    const jobId = params?.get('job_id') || '';
    if (jobId && !/^[0-9a-f]{32}$/.test(jobId)) return {status:400,body:{error:'任务标识无效。'}};
    if (params?.get('chart_only') === '1') {
      if (!/^[a-z0-9_-]{1,40}$/i.test(acct) || !/^[a-z0-9^][a-z0-9._:^=/!-]{0,95}$/i.test(symbol))
        return {status:400,body:{error:'无效的图表代码。'}};
      const result = await forward(path,options);
      if (result.status !== 200) return result;
      const body = result.body;
      if (!body?.ok || body.chart_only !== true || body.acct !== acct || body.symbol !== symbol || !Array.isArray(body.jobs))
        return {status:502,body:{error:'图表任务与当前品种不匹配。'}};
      return {status:200,body:{ok:true,acct,symbol,chart_only:true,jobs:body.jobs,model:body.model,positions:[],held_symbols:[]}};
    }
    if (!/^[a-z0-9_-]{1,40}$/i.test(acct) || !/^[A-Z0-9_]{3,40}$/.test(symbol))
      return {status:400,body:{error:'无效的账户或币安交易对。'}};
    const key = `${acct}|${symbol}|${jobId}`;
    let entry = charts.get(key);
    if (!entry) {
      if (charts.size >= MAX_CHARTS) {
        const oldest = [...charts.entries()].find(([, item]) => !item.pending);
        if (!oldest) return {status:503,body:{error:'仓位查询繁忙，请稍后重试。'}};
        clearTimeout(oldest[1].expire); charts.delete(oldest[0]);
      }
      entry = { failures:0, retryAt:0 };
    }
    charts.delete(key); charts.set(key,entry);
    if (entry.pending) return entry.pending;
    if (entry.retryAt > now()) return failure(entry);
    entry.pending = load(entry,options,acct,symbol).finally(() => { entry.pending = null; });
    return entry.pending;
  };
}
