import { clampBox } from './chart-legend.js';

const POSITION_KEY = 'chartbridge-portfolio-position-v1';
const LEGEND_SAFE_X = 680;
const LEGEND_SAFE_Y = 96;

function rectsOverlap(a, b, pad = 8) {
  return a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;
}

// Guard restored/clamped positions against overlapping #chart-legend (and #secondary-controls in dual mode).
export function avoidChartLegendOverlap(point, bounds, options = {}) {
  const safeX = options.safeX ?? LEGEND_SAFE_X;
  const safeY = options.safeY ?? LEGEND_SAFE_Y;
  const avoidRects = Array.isArray(options.avoidRects) ? options.avoidRects : [];
  const hostW = options.hostWidth || 200;
  const hostH = options.hostHeight || 36;
  const clamped = clampBox(point, bounds);
  let next = clamped;
  if (clamped.x < safeX && clamped.y < safeY) {
    if (bounds.maxX >= safeX) {
      next = clampBox({ x: safeX, y: clamped.y }, bounds);
    } else {
      next = clampBox({ x: clamped.x, y: safeY }, bounds);
    }
  }
  if (avoidRects.length && avoidRects.some(r => rectsOverlap({ x: next.x, y: next.y, w: hostW, h: hostH }, r, 8))) {
    const bottomRight = clampBox({ x: bounds.maxX - (options.open ? 0 : 54), y: bounds.maxY - 38 }, bounds);
    if (!avoidRects.some(r => rectsOverlap({ x: bottomRight.x, y: bottomRight.y, w: hostW, h: hostH }, r, 8))) {
      return bottomRight;
    }
    const maxBottom = Math.max(safeY, ...avoidRects.map(r => r.y + r.h + 10));
    return clampBox({ x: next.x, y: maxBottom }, bounds);
  }
  return next;
}

function measureLegendSafeZone(container, host) {
  let safeX = LEGEND_SAFE_X;
  let safeY = LEGEND_SAFE_Y;
  const avoidRects = [];
  if (container?.getBoundingClientRect) {
    const cBox = container.getBoundingClientRect();
    const legend = container.querySelector?.('#chart-legend');
    if (legend?.getBoundingClientRect) {
      const lBox = legend.getBoundingClientRect();
      if (lBox.width > 0 && lBox.height > 0) {
        const x = Math.floor(lBox.left - cBox.left);
        const y = Math.floor(lBox.top - cBox.top);
        const w = Math.ceil(lBox.width);
        const h = Math.ceil(lBox.height);
        avoidRects.push({ x, y, w, h });
        const right = x + w + 12;
        const bottom = y + h + 8;
        if (right > safeX) safeX = right;
        if (bottom > safeY) safeY = bottom;
      }
    }
    const secLegend = container.querySelector?.('#secondary-controls');
    if (secLegend?.getBoundingClientRect) {
      const sBox = secLegend.getBoundingClientRect();
      if (sBox.width > 0 && sBox.height > 0) {
        avoidRects.push({
          x: Math.floor(sBox.left - cBox.left),
          y: Math.floor(sBox.top - cBox.top),
          w: Math.ceil(sBox.width),
          h: Math.ceil(sBox.height),
        });
      }
    }
  }
  return {
    safeX,
    safeY,
    avoidRects,
    hostWidth: host?.offsetWidth || 200,
    hostHeight: host?.offsetHeight || 36,
    open: host?.dataset?.open === 'true',
  };
}

// Store only the user's preferred location, normalized to the movable area.
export function bindPortfolioPosition(container, host, handles, onTouchTap) {
  let preferred = null, placed = { x: 0, y: 0 }, drag = null, suppressClick = false;
  try {
    const value = JSON.parse(localStorage.getItem(POSITION_KEY));
    if (value && [value.x,value.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) preferred = value;
  } catch {}
  const bounds = () => {
    const freeX = Math.max(0, container.clientWidth - host.offsetWidth);
    const freeY = Math.max(0, container.clientHeight - host.offsetHeight);
    const minX = Math.min(8, freeX / 2), minY = Math.min(8, freeY / 2);
    return { minX, minY, maxX:freeX-minX, maxY:freeY-minY };
  };
  function place(pixel) {
    host.style.setProperty('--portfolio-max-height',Math.max(0,container.clientHeight-16)+'px');
    const b = bounds();
    const target = pixel || (preferred
      ? { x:b.minX+preferred.x*(b.maxX-b.minX), y:b.minY+preferred.y*(b.maxY-b.minY) }
      : { x:b.maxX - (host.dataset.open==='true' ? 0 : 54), y:b.maxY - 38 });
    placed = pixel ? clampBox(target, b) : avoidChartLegendOverlap(target, b, measureLegendSafeZone(container, host));
    host.style.left = placed.x+'px'; host.style.top = placed.y+'px';
  }
  function save() {
    const b = bounds();
    preferred = {x:(placed.x-b.minX)/Math.max(1,b.maxX-b.minX), y:(placed.y-b.minY)/Math.max(1,b.maxY-b.minY)};
    try { localStorage.setItem(POSITION_KEY,JSON.stringify(preferred)); } catch {}
  }
  for (const handle of handles) {
    handle.title = '拖动或用方向键移动，Shift 加速，Home 复位';
    handle.addEventListener('pointerdown',e=>{
      if(drag || !e.isPrimary || e.button!==0)return;
      suppressClick=false;
      drag={ id:e.pointerId, x:e.clientX, y:e.clientY, start:{...placed}, moved:false };
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove',e=>{
      if(drag?.id!==e.pointerId)return;
      const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
      if(!drag.moved && Math.hypot(dx,dy)<4)return;
      drag.moved=true;host.dataset.dragging='true';
      place({x:drag.start.x+dx,y:drag.start.y+dy});
    });
    function end(e) {
      if(drag?.id!==e.pointerId)return;
      const moved=drag.moved;drag=null;delete host.dataset.dragging;
      if(moved){
        suppressClick=true;
        if(e.type==='pointerup')save();else place();
      }
      if(handle.hasPointerCapture(e.pointerId))handle.releasePointerCapture(e.pointerId);
      // Browsers can omit the compatibility click on a tap immediately after a touch drag.
      if(!moved && e.type==='pointerup' && e.pointerType==='touch'){
        suppressClick=true;onTouchTap?.(handle);
      }
    }
    handle.addEventListener('pointerup',end);handle.addEventListener('pointercancel',end);handle.addEventListener('lostpointercapture',end);
    handle.addEventListener('click',e=>{
      if(suppressClick && e.detail>0){e.preventDefault();e.stopImmediatePropagation();}
      suppressClick=false;
    },true);
    handle.addEventListener('keydown',e=>{
      const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
      if(!delta && e.key!=='Home')return;
      e.preventDefault(); e.stopPropagation();
      if(e.key==='Home'){preferred=null;try{localStorage.removeItem(POSITION_KEY);}catch{}place();return;}
      const step=e.shiftKey?24:4;
      place({x:placed.x+step*delta[0],y:placed.y+step*delta[1]});save();
    });
  }
  const observer=new ResizeObserver(()=>{if(!drag)place();});
  observer.observe(container);observer.observe(host);
  if(typeof MutationObserver==='function'){
    const mo=new MutationObserver(()=>{if(!drag)requestAnimationFrame(()=>{if(!drag)place();});});
    mo.observe(container,{childList:true,attributes:true,attributeFilter:['class']});
  }
  place();
  return place;
}
