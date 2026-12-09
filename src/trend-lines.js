const trendTools = new Set(['segment', 'rayLine', 'straightLine']);
export const isTrendLine = name => trendTools.has(name);
// The existing collaboration format accepts string extension data for line tools.
export const TREND_SESSION_GRID = 'chartbridge:session-grid:v1';
