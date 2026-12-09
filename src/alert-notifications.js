import { openEventSource } from './event-source.js';

const SESSION_KEY = 'chartbridge-alert-notifications-v1';
const SOUND_KEY = 'chartbridge-alert-sound-enabled-v1';

function readJson(storage, key, fallback) {
  try { return JSON.parse(storage?.getItem(key) || 'null') || fallback; } catch { return fallback; }
}
function writeJson(storage, key, value) {
  try { storage?.setItem(key, JSON.stringify(value)); } catch { /* Storage can be unavailable in private browsing. */ }
}
const keyOf = alert => `${alert.id}:${alert.firedAt}`;
const priceText = value => Number.isFinite(value) ? new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 8 }).format(value) : '—';

// The stream is independent from market subscriptions: every open terminal can
// see every committed alert, including those for a symbol outside its watchlist.
export function mountAlertNotifications({ root, session = sessionStorage, storage = localStorage, onLocate, onSnapshot, onSoundChange, startedAt = Date.now() }) {
  const saved = readJson(session, SESSION_KEY, {});
  const seen = new Set(Array.isArray(saved.seen) ? saved.seen : []);
  let cards = Array.isArray(saved.cards) ? saved.cards.filter(item => item?.id && item?.firedAt) : [];
  let cursor = Number.isFinite(saved.cursor) ? saved.cursor : null;
  let enabled = true;
  try { enabled = storage?.getItem(SOUND_KEY) !== '0'; } catch { /* Default to enabled. */ }
  let audio = null, blocked = false, unavailable = false, lastSoundAt = 0;

  function save() {
    writeJson(session, SESSION_KEY, { seen: [...seen].slice(-200), cards: cards.slice(-100), cursor });
  }
  function soundState() {
    return { enabled, blocked, unavailable, ready: audio?.state === 'running' };
  }
  function announceSound() { onSoundChange?.(soundState()); }

  function context() {
    if (audio) return audio;
    const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Audio) { unavailable = true; announceSound(); return null; }
    try { audio = new Audio(); } catch { unavailable = true; announceSound(); }
    return audio;
  }
  async function unlock() {
    if (!enabled) return false;
    const ctx = context();
    if (!ctx) return false;
    try {
      if (ctx.state !== 'running') await ctx.resume();
      blocked = ctx.state !== 'running';
    } catch { blocked = true; }
    announceSound();
    return !blocked;
  }
  function chime(ctx) {
    // Two short, soft notes with shaped envelopes avoid a harsh system beep.
    const now = ctx.currentTime;
    for (const [offset, frequency] of [[0, 659.25], [0.18, 880]]) {
      const tone = ctx.createOscillator(), gain = ctx.createGain();
      tone.type = 'sine'; tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.10, now + offset + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.35);
      tone.connect(gain); gain.connect(ctx.destination);
      tone.start(now + offset); tone.stop(now + offset + 0.36);
    }
  }
  function play({ preview = false } = {}) {
    if (!enabled) return;
    const requestedAt = Date.now();
    if (!preview && requestedAt - lastSoundAt < 900) return;
    if (!preview) lastSoundAt = requestedAt;
    const ctx = context();
    if (!ctx) return;
    if (ctx.state === 'running') { blocked = false; chime(ctx); announceSound(); return; }
    const timer = setTimeout(() => {
      if (ctx.state !== 'running') { blocked = true; announceSound(); render(); }
    }, 500);
    void unlock().then(ready => {
      clearTimeout(timer);
      // A browser may defer resume until a later click. Do not play an old alert
      // at an unrelated time; the visible card continues to explain the lock.
      if (ready && (preview || Date.now() - requestedAt < 2000)) chime(ctx);
      render();
    });
  }
  function unlockOnInteraction() {
    if (!enabled || audio?.state === 'running') return;
    void unlock().then(ready => { if (ready) render(); });
  }
  document.addEventListener('pointerdown', unlockOnInteraction, true);
  document.addEventListener('keydown', unlockOnInteraction, true);

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function dismiss(key) {
    cards = cards.filter(item => keyOf(item) !== key);
    save(); render();
  }
  const modal = document.querySelector('#modal');
  function placeRoot() {
    // Modal dialogs make the rest of the document inert, including popovers.
    // Place the notification inside the open dialog so its buttons stay usable.
    const parent = modal?.open ? modal : document.body;
    if (root.parentElement === parent) return;
    if (typeof root.hidePopover === 'function' && root.matches(':popover-open')) root.hidePopover();
    parent.append(root);
  }
  const modalObserver = new MutationObserver(() => { placeRoot(); render(); });
  if (modal) modalObserver.observe(modal, { attributes: true, attributeFilter: ['open'] });
  function createCard(alert) {
    const key = keyOf(alert), card = element('article', 'alert-notification');
    card.dataset.alertNotification = key;
    card.setAttribute('role', 'alert');
    const heading = element('div', 'alert-notification-heading');
    const badge = element('span', 'alert-notification-icon', '◉');
    badge.setAttribute('aria-hidden', 'true');
    const title = element('div', 'alert-notification-title');
    title.append(element('strong', '', alert.external?'TradingView 外部警报':'价格警报已触发'), element('span', '', alert.symbol));
    const close = element('button', 'alert-notification-close', '×');
    close.type = 'button'; close.setAttribute('aria-label', `关闭 ${alert.symbol} 警报`);
    close.addEventListener('click', () => dismiss(key));
    heading.append(badge, title, close);
    const prices = element('p', 'alert-notification-prices');
    if(!alert.external)prices.append(element('span', '', '目标价格'), element('strong', '', priceText(alert.price)));
    prices.append(element('span', '', '触发价格'), element('strong', '', priceText(alert.triggerPrice)));
    card.append(heading, prices);
    if (alert.message) card.append(element('p', 'alert-notification-message', alert.message));
    const footer = element('div', 'alert-notification-footer');
    const timestamp = new Date(alert.firedAt);
    footer.append(element('time', '', Number.isFinite(timestamp.getTime()) ? timestamp.toLocaleString('zh-CN', { hour12: false }) : ''));
    const locate = element('button', 'alert-notification-locate', '查看图表');
    locate.type = 'button'; locate.addEventListener('click', () => { void onLocate?.(alert); });
    footer.append(locate); card.append(footer);
    return card;
  }
  function render() {
    placeRoot();
    const keys = new Set(cards.map(keyOf));
    const existing = new Map([...root.children].map(node => [node.dataset.alertNotification, node]));
    for (const [key, node] of existing) if (!keys.has(key)) node.remove();
    for (const alert of cards) {
      const key = keyOf(alert);
      let card = existing.get(key);
      if (!card) { card = createCard(alert); root.append(card); }
      let sound = card.querySelector('.alert-notification-sound');
      if (enabled && blocked && !sound) {
        sound = element('button', 'alert-notification-sound');
        sound.type = 'button'; sound.addEventListener('click', () => play({ preview: true }));
        card.append(sound);
      }
      if (sound) { sound.hidden = !enabled; sound.textContent = blocked ? '点击启用提示音' : '试听提示音'; }
    }
    if (typeof root.showPopover === 'function') {
      if (cards.length && !root.matches(':popover-open')) root.showPopover();
      else if (!cards.length && root.matches(':popover-open')) root.hidePopover();
    } else root.hidden = !cards.length;
  }
  function receive(snapshot) {
    if (!Array.isArray(snapshot?.alerts) || !Number.isFinite(snapshot.asOf)) return;
    onSnapshot?.(snapshot.alerts);
    const asOf = snapshot.asOf;
    if (cursor === null) cursor = asOf - Math.max(0, Date.now() - startedAt) - 1000;
    if (cursor > asOf) cursor = asOf;
    let added = false;
    for (const alert of [...snapshot.alerts, ...(Array.isArray(snapshot.externalAlerts)?snapshot.externalAlerts:[])]) {
      if (!alert?.id || !alert.symbol || !Number.isFinite(alert.firedAt) || alert.firedAt < cursor) continue;
      const key = keyOf(alert);
      if (seen.has(key)) continue;
      seen.add(key);
      cards.push({ id: alert.id, external: alert.external===true, symbol: alert.symbol, price: alert.price, triggerPrice: alert.triggerPrice, firedAt: alert.firedAt, message: alert.message || '' });
      added = true;
    }
    cursor = asOf;
    save();
    if (added) { render(); play(); }
  }
  function setSoundEnabled(value) {
    enabled = Boolean(value); blocked = false;
    try { storage?.setItem(SOUND_KEY, enabled ? '1' : '0'); } catch { /* Keep this tab's preference. */ }
    announceSound(); render();
    if (enabled) play({ preview: true });
  }

  render();
  const source = openEventSource('/api/alerts/events', ['snapshot']);
  source.addEventListener('snapshot', event => { try { receive(JSON.parse(event.data)); } catch { /* Ignore malformed records. */ } });
  return { soundState, setSoundEnabled, previewSound: () => play({ preview: true }), close() {
    source.close(); document.removeEventListener('pointerdown', unlockOnInteraction, true); document.removeEventListener('keydown', unlockOnInteraction, true);
    modalObserver.disconnect();
    void audio?.close();
  } };
}
