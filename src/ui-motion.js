// Motion stays on interface surfaces; chart geometry never participates.
export function createUIMotion() {
  const document = globalThis.document;
  const preference = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const prices = new Map();
  const priceKeys = new WeakMap();
  const revealKeys = new WeakMap();
  const animations = new WeakMap();
  const active = new Set();
  const counters = new Set();
  const maxPrices = 300;
  let destroyed = false;

  const cancel = element => {
    const animation = animations.get(element);
    if (!animation) return;
    active.delete(animation);
    animations.delete(element);
    animation.cancel();
  };

  const cancelAll = () => {
    for (const animation of active) animation.cancel();
    active.clear();
    for (const finish of counters) finish();
  };

  const motionAllowed = element => !destroyed
    && !preference?.matches
    && !document?.hidden
    && element?.isConnected
    && typeof element.animate === 'function';

  const animate = (element, keyframes, options) => {
    cancel(element);
    const animation = element.animate(keyframes, options);
    animations.set(element, animation);
    active.add(animation);
    const clean = () => {
      active.delete(animation);
      if (animations.get(element) === animation) animations.delete(element);
    };
    // Cancellation rejects finished; handle both outcomes without leaking promises.
    animation.finished.then(clean, clean);
  };

  const rememberPrice = (key, value) => {
    prices.delete(key);
    prices.set(key, value);
    if (prices.size > maxPrices) prices.delete(prices.keys().next().value);
  };

  const preferenceChanged = () => {
    if (preference.matches) cancelAll();
  };
  const visibilityChanged = () => {
    if (document.hidden) cancelAll();
  };
  preference?.addEventListener?.('change', preferenceChanged);
  document?.addEventListener('visibilitychange', visibilityChanged);

  return {
    price(element, value, key) {
      if (destroyed || !element || key == null) return;
      const previousKey = priceKeys.get(element);
      const switched = previousKey !== undefined && previousKey !== key;
      priceKeys.set(element, key);

      if (!Number.isFinite(value)) {
        prices.delete(key);
        cancel(element);
        return;
      }

      const previous = prices.get(key);
      rememberPrice(key, value);
      if (switched || !motionAllowed(element)) {
        cancel(element);
        return;
      }
      if (previous === undefined || previous === value) return;

      element.dataset.tick = value > previous ? 'up' : 'down';
      animate(element, [{ opacity: 1 }, { opacity: 0 }], {
        pseudoElement: '::after', duration: 180, easing: 'ease-out',
      });
    },

    countUp(element, value, format) {
      if (!Number.isFinite(value) || value === 0 || !motionAllowed(element) || !element.getClientRects().length) return;
      const finalText = element.textContent;
      const accessible = document.createElement('span');
      accessible.className = 'visually-hidden';
      accessible.textContent = finalText;
      const visual = document.createElement('span');
      visual.setAttribute('aria-hidden', 'true');
      visual.textContent = format(0);
      element.replaceChildren(accessible, visual);
      const start = performance.now();
      let frame;
      const finish = () => {
        cancelAnimationFrame(frame);
        counters.delete(finish);
        element.textContent = finalText;
      };
      const tick = now => {
        const progress = Math.max(0, Math.min(1, (now - start) / 420));
        if (progress >= 1 || !element.isConnected) return finish();
        visual.textContent = format(value * (1 - (1 - progress) ** 3));
        frame = requestAnimationFrame(tick);
      };
      counters.add(finish);
      frame = requestAnimationFrame(tick);
    },

    reveal(element, key) {
      if (destroyed || !element || key == null) return;
      const previous = revealKeys.get(element);
      revealKeys.set(element, key);
      if (previous === undefined || previous === key) return;
      cancel(element);
      if (!motionAllowed(element) || element.hidden || element.classList?.contains('hidden')) return;
      if (!element.getClientRects().length) return;
      if (globalThis.getComputedStyle(element).visibility !== 'visible') return;
      animate(element, [{ opacity: 0 }, { opacity: 1 }], {
        duration: 200,
        easing: 'ease-out',
      });
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAll();
      prices.clear();
      preference?.removeEventListener?.('change', preferenceChanged);
      document?.removeEventListener('visibilitychange', visibilityChanged);
    },
  };
}
