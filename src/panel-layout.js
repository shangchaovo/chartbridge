// Saved sizes are shared; each viewport clamps their presentation locally.
export function initPanelLayout({storage=localStorage}={}) {
  const main = document.querySelector('.main-column');
  const workspace = document.querySelector('.workspace');
  const root = document.documentElement;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const panels = [
    {id:'research-resizer', key:'shanhai-research-height', css:'--research-height', axis:'y', className:'resizing-height',
      initial:() => Math.min(260, Math.max(180, Math.round(main.clientHeight * 0.30))),
      bounds:() => {
        const fixed = [...main.children]
          .filter(el => !el.matches('.chart-area,.research-dock,.drawing-selection'))
          .reduce((sum, el) => sum + el.getBoundingClientRect().height, 0);
        const collapsed = document.body.classList.contains('chart-collapsed');
        const available = Math.max(120, main.clientHeight - fixed - (collapsed ? 0 : 240));
        const max = collapsed ? available : Math.min(available, Math.max(240, Math.round(main.clientHeight * 0.45)));
        return [Math.min(180, max), max];
      }},
    {id:'watchlist-resizer', key:'shanhai-watchlist-width', css:'--watchlist-width', axis:'x', className:'resizing-width',
      initial:() => 320,
      bounds:() => [240, Math.max(240, Math.min(540, workspace.clientWidth - 440))]},
  ];
  for (const panel of panels) {
    const handle = document.getElementById(panel.id);
    if (!handle) continue;
    const stored = Number(storage.getItem(panel.key));
    panel.value = stored > 0 && Number.isFinite(stored) ? stored : panel.initial();
    panel.preferred = panel.value;
    const apply = value => {
      const [min, max] = panel.bounds();
      panel.value = clamp(value, min, max);
      root.style.setProperty(panel.css, `${Math.round(panel.value)}px`);
      handle.setAttribute('aria-valuemin', String(Math.round(min)));
      handle.setAttribute('aria-valuemax', String(Math.round(max)));
      handle.setAttribute('aria-valuenow', String(Math.round(panel.value)));
      handle.setAttribute('aria-valuetext', `${Math.round(panel.value)} 像素`);
    };
    const save = () => {panel.preferred=panel.value;storage.setItem(panel.key, String(Math.round(panel.preferred)));};
    panel.refresh = (reload=false) => {
      if(reload){const next=Number(storage.getItem(panel.key));panel.preferred=next>0&&Number.isFinite(next)?next:panel.initial();}
      if(!drag)apply(panel.preferred);
    };
    let drag = null;
    const coordinate = event => panel.axis === 'y' ? event.clientY : event.clientX;
    const onWindowMove = event => {
      if (drag && (event.pointerId == null || drag.pointerId === event.pointerId)) {
        apply(drag.value + drag.coordinate - coordinate(event));
      }
    };
    const onWindowUp = () => end();
    const onWindowCancel = () => end(true);
    const end = (cancel = false) => {
      if (!drag) return;
      const {pointerId, value} = drag;
      drag = null;
      window.removeEventListener('pointermove', onWindowMove, true);
      window.removeEventListener('pointerup', onWindowUp, true);
      window.removeEventListener('pointercancel', onWindowCancel, true);
      if (cancel) apply(value); else save();
      document.body.classList.remove(panel.className);
      if (pointerId != null && handle.hasPointerCapture?.(pointerId)) {
        try { handle.releasePointerCapture(pointerId); } catch {}
      }
    };
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      drag = {pointerId:event.pointerId, coordinate:coordinate(event), value:panel.value};
      try { handle.setPointerCapture(event.pointerId); } catch {}
      handle.focus({preventScroll:true});
      document.body.classList.add(panel.className);
      window.addEventListener('pointermove', onWindowMove, true);
      window.addEventListener('pointerup', onWindowUp, true);
      window.addEventListener('pointercancel', onWindowCancel, true);
    });
    handle.addEventListener('lostpointercapture', () => end());
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && drag) {event.preventDefault(); end(true);}
    });
    handle.addEventListener('dblclick', () => {apply(panel.initial()); save();});
    handle.addEventListener('keydown', event => {
      const grow = panel.axis === 'y' ? 'ArrowUp' : 'ArrowLeft';
      const shrink = panel.axis === 'y' ? 'ArrowDown' : 'ArrowRight';
      if (![grow, shrink, 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const [min, max] = panel.bounds();
      apply(event.key === 'Home' ? min : event.key === 'End' ? max : panel.value + (event.key === grow ? 1 : -1) * (event.shiftKey ? 40 : 12));
      save();
    });
    apply(panel.value);
  }

  // Close the top-right overflow menu cleanly on outside clicks, Escape, or action clicks.
  const moreMenu = document.getElementById('toolbar-more');
  if (moreMenu && !moreMenu.dataset.boundClose) {
    moreMenu.dataset.boundClose = '1';
    document.addEventListener('pointerdown', event => {
      if (moreMenu.open && !moreMenu.contains(event.target)) moreMenu.open = false;
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && moreMenu.open) {
        moreMenu.open = false;
        moreMenu.querySelector('summary')?.focus({preventScroll:true});
      }
    });
    moreMenu.addEventListener('click', event => {
      if (event.target.closest('.toolbar-more-menu button')) moreMenu.open = false;
    });
  }

  // Keep #drawing-selection clear of #chart-legend and #drawing-favorites without shifting the legend.
  const selectionBar = document.getElementById('drawing-selection');
  const chartArea = document.getElementById('chart-area');
  const overlap = (a, b, pad = 6) => a.left < b.right + pad && a.right + pad > b.left && a.top < b.bottom + pad && a.bottom + pad > b.top;
  let adjustingSelection = false;
  const avoidSelectionCollision = () => {
    if (adjustingSelection || !selectionBar || !main || !chartArea || selectionBar.classList.contains('hidden') || selectionBar.classList.contains('dragging')) return;
    const colRect = main.getBoundingClientRect();
    const areaRect = chartArea.getBoundingClientRect();
    const w = selectionBar.offsetWidth || 260;
    const h = selectionBar.offsetHeight || 36;
    const pad = 8;
    const maxX = Math.max(pad, main.clientWidth - w - pad);
    const maxY = Math.max(pad, (areaRect.bottom - colRect.top) - h - pad);
    const curLeft = selectionBar.offsetLeft;
    const curTop = selectionBar.offsetTop;
    const curRect = {left: colRect.left + curLeft, top: colRect.top + curTop, right: colRect.left + curLeft + w, bottom: colRect.top + curTop + h};
    const legend = document.getElementById('chart-legend');
    const favs = document.getElementById('drawing-favorites');
    const hitsLegend = legend && legend.offsetWidth > 0 && overlap(curRect, legend.getBoundingClientRect(), 6);
    const hitsFavs = favs && !favs.classList.contains('hidden') && favs.offsetWidth > 0 && overlap(curRect, favs.getBoundingClientRect(), 6);
    if (!hitsLegend && !hitsFavs) return;
    const legendRect = legend ? legend.getBoundingClientRect() : null;
    const legendRightRel = legendRect ? legendRect.right - colRect.left + 12 : pad;
    const legendBottomRel = legendRect ? legendRect.bottom - colRect.top + 8 : pad;
    let nextX = clamp(Math.round((main.clientWidth - w) / 2), pad, maxX);
    let nextY = pad;
    if (legendRect && nextX < legendRightRel) {
      if (legendRightRel + w <= main.clientWidth - pad) {
        nextX = clamp(Math.round(legendRightRel), pad, maxX);
      } else {
        nextY = clamp(Math.round(legendBottomRel), pad, maxY);
      }
    }
    if (favs && !favs.classList.contains('hidden') && favs.offsetWidth > 0) {
      const fRect = favs.getBoundingClientRect();
      const cand = {left: colRect.left + nextX, top: colRect.top + nextY, right: colRect.left + nextX + w, bottom: colRect.top + nextY + h};
      if (overlap(cand, fRect, 6)) {
        const belowFav = Math.round(fRect.bottom - colRect.top + 8);
        const aboveFav = Math.round(fRect.top - colRect.top - h - 8);
        nextY = clamp(belowFav <= maxY ? belowFav : aboveFav, pad, maxY);
      }
    }
    if (Math.abs(nextX - curLeft) < 2 && Math.abs(nextY - curTop) < 2) return;
    adjustingSelection = true;
    selectionBar.style.left = `${nextX}px`;
    selectionBar.style.top = `${nextY}px`;
    requestAnimationFrame(() => { adjustingSelection = false; });
  };
  if (selectionBar && !selectionBar.dataset.collisionGuard) {
    selectionBar.dataset.collisionGuard = '1';
    const selObserver = new MutationObserver(() => {
      if (!adjustingSelection && !selectionBar.classList.contains('hidden') && !selectionBar.classList.contains('dragging')) {
        requestAnimationFrame(avoidSelectionCollision);
      }
    });
    selObserver.observe(selectionBar, {attributes: true, attributeFilter: ['class', 'style']});
  }

  // Ensure #drawing-transfer-picker stays strictly within viewport bounds and never overflows 900px screens.
  const clampTransferPicker = () => {
    const picker = document.getElementById('drawing-transfer-picker');
    if (!picker) return;
    const isOpen = picker.matches?.(':popover-open') || (!picker.hidden && getComputedStyle(picker).display !== 'none');
    if (!isOpen) return;
    const rect = picker.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const pad = 16;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    const nextLeft = clamp(Math.round(rect.left), pad, maxLeft);
    const nextTop = clamp(Math.round(rect.top), pad, maxTop);
    if (Math.abs(nextLeft - rect.left) > 1) picker.style.left = `${nextLeft}px`;
    if (Math.abs(nextTop - rect.top) > 1) picker.style.top = `${nextTop}px`;
  };
  document.addEventListener('toggle', event => {
    if (event.target?.id === 'drawing-transfer-picker') {
      requestAnimationFrame(clampTransferPicker);
      setTimeout(clampTransferPicker, 60);
    }
  }, true);
  window.addEventListener('resize', clampTransferPicker);

  const refresh = (reload=false) => {
    panels.forEach(panel => panel.refresh?.(reload===true));
    avoidSelectionCollision();
    clampTransferPicker();
  };
  const observer = new ResizeObserver(() => refresh(false));
  if (main) observer.observe(main);
  if (workspace) observer.observe(workspace);
  return refresh;
}
