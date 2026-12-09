const MODELS = ['gpt-4o-mini', 'gpt-4.1-mini', 'deepseek-chat'];
export const MAGPIE_BASE = 'http://127.0.0.1:3425/v1';
const MAGPIE_MODELS = ['auto/deepseek-v4.1-flash', 'auto/glm-5.3-flash'];
const OPENAI_BASE = 'https://api.openai.com/v1';

export function isLocalMagpie(baseUrl) {
  let url;
  try { url=new URL(baseUrl); } catch { return false; }
  return url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname) && url.port==='3425' &&
    !url.username && !url.password && !url.search && !url.hash && /^\/v1(?:\/chat\/completions)?\/?$/.test(url.pathname);
}

export function publicAgentStatus(config) {
  const missing = [];
  const magpie = isLocalMagpie(config.baseUrl);
  const models = magpie ? MAGPIE_MODELS : MODELS;
  if (!config.apiKey && !magpie) missing.push('API key（data/agent.json 的 apiKey，或环境变量 OPENAI_API_KEY）');
  return {
    configured: missing.length === 0,
    missing,
    baseUrl: config.baseUrl,
    model: config.model,
    gateway: magpie ? 'Magpie' : '主机模型接口',
    models: models.includes(config.model) ? models : [config.model, ...models],
  };
}

export function mergeAgentConfig(saved, incoming = {}, env = process.env) {
  const file = saved && typeof saved === 'object' ? saved : {};
  const normalize = value => String(value).trim().replace(/\/$/, '').replace(/\/chat\/completions$/, '');
  const envBase = normalize(env.OPENAI_BASE_URL || OPENAI_BASE);
  const fileBase = normalize(file.baseUrl || OPENAI_BASE);
  const savedMagpie = isLocalMagpie(file.baseUrl);
  const baseUrl = normalize(incoming.baseUrl || (savedMagpie && fileBase) || env.OPENAI_BASE_URL || file.baseUrl || OPENAI_BASE);
  const sameFile = baseUrl===fileBase ? file : {};
  const sameEnv = baseUrl===envBase ? env : {};
  // 主机明确选择 Magpie 后，其他应用的 OpenAI 环境变量不能切换共享调用路线。
  const local = savedMagpie ? sameFile : {};
  const apiKey = String(incoming.apiKey || local.apiKey || sameEnv.OPENAI_API_KEY || sameFile.apiKey || '').trim();
  const model = String(incoming.model || local.model || sameEnv.OPENAI_MODEL || sameFile.model || (isLocalMagpie(baseUrl) ? MAGPIE_MODELS[0] : MODELS[0])).trim();
  return { apiKey, baseUrl, model };
}

const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata.google.internal.']);

export function chatCompletionsUrl(baseUrl) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('接口地址只支持 http 或 https。');
  if (url.username || url.password) throw new Error('接口地址不能包含账号或密码。');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (METADATA_HOSTS.has(host) || host === '169.254.169.254' || host === '169.254.170.2') {
    throw new Error('接口地址不能指向云元数据服务。');
  }
  const path = url.pathname.replace(/\/$/, '');
  if (!path.endsWith('/chat/completions')) url.pathname = `${path}/chat/completions`;
  return url;
}

export function candleBrief(candles, limit = 12) {
  return (Array.isArray(candles) ? candles : []).slice(-limit).map(bar => ({
    t: bar.timestamp, o: bar.open, h: bar.high, l: bar.low, c: bar.close,
  })).filter(bar => [bar.t, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite));
}

export function parseAgentAnnotations(raw, lastClose) {
  const text = String(raw || '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Agent 没有返回可解析的标注。');
  let data;
  try { data = JSON.parse(text.slice(start, end + 1)); }
  catch { throw new Error('Agent 返回的不是 JSON。'); }
  const list = Array.isArray(data.annotations) ? data.annotations : [];
  const annotations = [];
  for (const item of list) {
    if (!item || !['hline', 'text', 'range'].includes(item.kind)) continue;
    const price = Number(item.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    if (Number.isFinite(lastClose) && lastClose > 0 && (price < lastClose * 0.2 || price > lastClose * 5)) continue;
    const price2 = Number(item.price2);
    annotations.push({
      kind: item.kind,
      price,
      text: String(item.text || '').replace(/[\u0000-\u001f]/g, '').slice(0, 80),
      ...(Number.isFinite(price2) && price2 > 0 ? { price2 } : {}),
    });
    if (annotations.length >= 4) break;
  }
  if (!annotations.length) throw new Error('Agent 没有返回落在近期价格附近的标注。');
  return annotations;
}

export async function agentCompletion(config, messages, fetchImpl = fetch) {
  if (!publicAgentStatus(config).configured) {
    const error = new Error('缺少 API key。请写入 data/agent.json 或环境变量 OPENAI_API_KEY。');
    error.status = 409;
    throw error;
  }
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  const response = await fetchImpl(chatCompletionsUrl(config.baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: config.model, temperature: 0.2, messages }),
    redirect: 'error',
    signal: AbortSignal.timeout(90000),
  }).catch(error => { throw Object.assign(new Error(error.name==='TimeoutError'?'主机模型网关响应超时。':'无法连接主机的模型网关。'), {status:502}); });
  if (!response.ok) throw Object.assign(new Error(`模型网关返回 HTTP ${response.status}，请在主机检查模型与授权。`), {status:502});
  const payload = await response.json().catch(()=>{ throw Object.assign(new Error('模型网关返回了无法解析的响应。'),{status:502}); });
  return {content:payload?.choices?.[0]?.message?.content, model:typeof payload.model==='string' ? payload.model.slice(0,160) : null};
}

export async function requestAnnotations({ config, symbol, interval, candles, fetchImpl = fetch }) {
  const brief = candleBrief(candles);
  if (brief.length < 2) throw Object.assign(new Error('当前图表没有足够的真实 K 线。'), { status: 422 });
  const last = brief.at(-1);
  const {content} = await agentCompletion(config, [
    { role: 'system', content: '你是图表标注助手。只返回 JSON，不要解释。格式：{"annotations":[{"kind":"hline"|"text"|"range","price":数字,"price2":数字,"text":"简短中文"}]}。price 必须来自给定 K 线的高低点附近。最多 3 条。' },
    { role: 'user', content: JSON.stringify({symbol,interval,lastClose:last.c,bars:brief}) },
  ], fetchImpl);
  return {annotations:parseAgentAnnotations(content,last.c), model:config.model, symbol, interval, bars:brief.length};
}
