import { evaluate } from '../vendor/tradingview-desktop/src/connection.js';
import { tradingViewLayoutId } from './tv-local.mjs';

// This function runs in the connected chart tab. Only return chart data and
// complete visible watchlist state. It does not switch tabs or change the page.
export function readDesktopChartTab() {
  const attempt = fn => { try { return fn(); } catch { return undefined; } };
  const tv = window.TradingViewApi;
  const active = attempt(() => tv._activeChartWidgetWV.value());
  const widgets = attempt(() => tv._chartWidgetCollection.getAll()) || [];
  const panes = widgets.length ? widgets : active ? [active._chartWidget] : [];
  const styleKeys = ['linecolor', 'lineColor', 'color', 'linewidth', 'lineWidth', 'linestyle', 'lineStyle',
    'borderColor', 'bordercolor', 'borderWidth', 'borderwidth', 'borderStyle', 'borderstyle', 'width',
    'fillColor', 'fillcolor', 'backgroundColor', 'backgroundcolor', 'fillBackground', 'fill', 'closed', 'isClosed',
    'filled', 'transparency', 'text', 'textColor', 'textcolor', 'drawBackground',
    'fontSize', 'fontsize', 'bold', 'italic', 'extendLeft', 'extendRight', 'showLabel', 'showPrice',
    'showTime', 'showText', 'backgroundTransparency', 'zOrder', 'zorder', 'visible', 'frozen'];
  const propertiesOf = source => {
    const value = attempt(() => source.getProperties()) || attempt(() => source.properties().state()) || {};
    return Object.fromEntries(styleKeys.filter(key => ['string', 'number', 'boolean'].includes(typeof value[key]))
      .map(key => [key, typeof value[key] === 'string' ? value[key].slice(0, 1000) : value[key]]));
  };
  const drawing = (id, name, source) => {
    if (!source) return { id, name, points: [] };
    const points = attempt(() => source.getPoints()) || attempt(() => source.points()) || [];
    return {
      id: String(id || ''), name: String(name || ''),
      points: Array.isArray(points) ? points.slice(0, 2000).map(point => ({
        time: point.time ?? point.time_t ?? point.timestamp, price: point.price ?? point.value,
      })) : [],
      properties: propertiesOf(source),
      visible: attempt(() => source.isVisible()), locked: attempt(() => source.isLocked()),
    };
  };
  const charts = panes.slice(0, 16).flatMap((widget, index) => {
    const model = attempt(() => widget.model());
    const series = attempt(() => model.mainSeries());
    const api = [active?._chartWidget === widget ? active : null, attempt(() => tv.chart(index)),
      attempt(() => window.ChartApiInstance.chart(index)), attempt(() => widget.chartApi()),
      attempt(() => widget.api())].find(candidate => typeof candidate?.getAllShapes === 'function');
    const info = attempt(() => series.symbolInfo());
    const symbol = info?.full_name || attempt(() => api.symbol()) || attempt(() => series.symbol());
    if (typeof symbol !== 'string') return [];
    const shapes = attempt(() => api.getAllShapes());
    const sources = attempt(() => model.model().dataSources()) || attempt(() => model.dataSources());
    let drawings;
    if (Array.isArray(shapes)) {
      drawings = shapes.map(shape => drawing(shape.id, shape.name, attempt(() => api.getShapeById(shape.id))));
    } else if (Array.isArray(sources)) {
      drawings = sources.flatMap(source => {
        const type = attempt(() => source.toolname());
        return typeof type === 'string' && /^LineTool/.test(type)
          ? [drawing(attempt(() => source.id()), type, source)] : [];
      });
    }
    return [{ index, symbol, interval: attempt(() => api.resolution()) || attempt(() => series.interval()),
      chartType: attempt(() => api.chartType()) ?? attempt(() => series.style()), drawings }];
  });
  const rows = document.querySelectorAll('[class*="layout__area--right"] [data-symbol-full]');
  const row = rows[0];
  let list;
  if (row) {
    const reactKey = Object.keys(row).find(key => key.startsWith('__reactFiber'));
    for (let fiber = row[reactKey], hops = 0; fiber && hops < 45; fiber = fiber.return, hops++) {
      const state = fiber.memoizedProps?.current;
      if (state?.id && typeof state.name === 'string' && Array.isArray(state.symbols) && state.symbols.every(value => typeof value === 'string')) {
        list = { id: String(state.id), name: state.name, symbols: state.symbols };
        break;
      }
    }
  }
  return { charts, list };
}

export async function readDesktopImportSnapshot({ title, url, targetId }) {
  const result = await evaluate(`(${readDesktopChartTab.toString()})()`);
  const layout = tradingViewLayoutId(url) || `open:${targetId}`;
  return {
    lists: result?.list ? [result.list] : [],
    charts: (result?.charts || []).map(({ index, ...chart }, _, charts) => ({ ...chart,
      id: `${layout}:${index}`, name: charts.length > 1 ? `${title} · 图表 ${index + 1}` : title,
      ...(charts.length > 1 ? { pane: index + 1 } : {}),
    })),
  };
}
