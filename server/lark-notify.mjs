import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { hostname, type } from 'node:os';
import { join } from 'node:path';
import { resolveFeishuWebhook, sendFeishuText } from './feishu.mjs';

export function larkLaunch(env = process.env, exists = existsSync) {
  const candidates = [];
  if (env.LARK_CLI_SCRIPT) candidates.push(env.LARK_CLI_SCRIPT);
  for (const root of [env.APPDATA, env.LOCALAPPDATA]) {
    if (root) candidates.push(join(root, 'npm', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js'));
  }
  for (const script of candidates) {
    if (script && exists(script)) return { command: process.execPath, argsPrefix: [script] };
  }
  return null;
}

function cliArgsAllowed(args) {
  return Array.isArray(args) && args.every(arg => typeof arg === 'string' && arg.length <= 2000 && !/[\0\r\n%]/.test(arg));
}

export function runLark(args, { timeoutMs = 25000, spawnImpl = spawn, env = process.env, exists = existsSync } = {}) {
  if (!cliArgsAllowed(args)) return Promise.resolve({ code: -1, stdout: '', stderr: 'invalid arguments' });
  const launch = larkLaunch(env, exists);
  if (!launch) return Promise.resolve({ code: -1, stdout: '', stderr: 'lark-cli script not found' });
  return new Promise(resolve => {
    let child;
    try {
      child = spawnImpl(launch.command, [...launch.argsPrefix, ...args], {
        windowsHide: true,
        shell: false,
        env: { ...env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' },
      });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: error.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); resolve({ code: -1, stdout, stderr: 'timeout' }); }, timeoutMs);
    child.stdout?.on('data', chunk => { stdout += chunk; });
    child.stderr?.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: error.message }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
  });
}

export function parseLarkJson(text) {
  const start = String(text || '').indexOf('{');
  const end = String(text || '').lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

async function priceNoticeTarget({ run = runLark, readConfig, env = process.env } = {}) {
  let config;
  try {
    config = readConfig ? await readConfig() : {};
    if (!config || typeof config !== 'object' || Array.isArray(config)) return { reason: 'invalid_config' };
  } catch {
    return { reason: 'invalid_config' };
  }
  if (!Object.hasOwn(config, 'feishuBot')) {
    const webhook = await resolveFeishuWebhook({ env, readConfig: () => config });
    if (!webhook.configured) return { reason: webhook.invalid ? 'invalid_webhook' : 'missing_webhook' };
    return { transport: 'feishu-webhook', label: '价格提醒发往已配置的飞书群机器人。', webhook };
  }
  const bot = config.feishuBot;
  if (!bot || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(bot.profile ?? '') ||
      !/^cli_[a-zA-Z0-9]+$/.test(bot.appId ?? '') || !/^oc_[a-zA-Z0-9]+$/.test(bot.chatId ?? '')) {
    return { reason: 'invalid_config' };
  }
  // Services started from a gateway also inherit its session/profile markers.
  const standalone = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(HERMES|OPENCLAW)_/i.test(key)));
  const execute = args => run(['--profile', bot.profile, ...args], { env: standalone });
  const status = await execute(['auth', 'status', '--json']);
  const identity = parseLarkJson(status.stdout);
  if (status.code !== 0 || identity?.appId !== bot.appId || identity.identities?.bot?.available !== true) {
    return { reason: 'cli_unavailable' };
  }
  return { transport: 'lark-cli-bot', label: `价格提醒由业务机器人发往「${bot.name || 'Trading 信号'}」。`, chatId: bot.chatId, execute };
}

export async function channelStatus(options) {
  const target = await priceNoticeTarget(options);
  return {
    configured: Boolean(target.transport), transport: target.transport || 'none', label: target.label || '',
    missing: target.reason ? '请核对价格提醒的飞书应用、群和本机 CLI 配置。' : '',
  };
}

async function sendToChat(target, text, idempotencyKey) {
  const machine = hostname().split('.')[0].toUpperCase();
  const system = { Windows_NT: 'Windows', Darwin: 'macOS' }[type()] || type();
  const uuid = String(idempotencyKey || 'shanhai-alert').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 50) || 'shanhai-alert';
  const result = await target.execute([
    'im', '+messages-send', '--as', 'bot', '--chat-id', target.chatId,
    '--text', (`【图桥 · 价格提醒｜${machine}·${system}｜图桥直发】 ${text}`).replace(/[\0\r\n]/g, ' ').replace(/%/g, '％').slice(0, 2000), '--idempotency-key', uuid,
  ]);
  const body = parseLarkJson(result.stdout) || parseLarkJson(result.stderr);
  if (result.code === 10 || body?.error?.type === 'confirmation') return { sent: false, reason: 'confirmation_required' };
  const receipt = body?.data?.message || body?.data;
  if (result.code !== 0 || body?.ok !== true || !receipt?.message_id || (receipt.chat_id && receipt.chat_id !== target.chatId)) {
    return { sent: false, reason: 'cli_rejected' };
  }
  return { sent: true, messageId: receipt.message_id };
}

export async function deliverPriceNotice(text, options = {}) {
  const target = await priceNoticeTarget(options);
  if (target.reason) return { sent: false, commit: false, reason: target.reason };
  const result = target.webhook ? await sendFeishuText(target.webhook, text) : await sendToChat(target, text, options.idempotencyKey);
  return { ...result, commit: result.sent, notice: result.sent ? target.transport : result.reason, channel: target.transport };
}
