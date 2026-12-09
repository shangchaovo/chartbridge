// KLineCharts 9.8.12 (Apache-2.0) build-time patches:
// 1. Rapid-anchor click preservation & fixed-anchor double-click / path restore
// 2. Wider zoom-out range (BarSpaceLimitConstants.MIN = 0.25)
// 3. Sub-pixel X coordinate precision (dataIndexToCoordinate)
// 4. Thin-box border visibility fallback (drawRect)
// 5. Zoom-out safe horizontalRayLine direction & viewport clipping
// 6. Liang-Barsky viewport clipping & collapse guards for rayLine, segment & straightLine
// 7. fibonacciLine anchor-span, viewport clipping, high-contrast labels & collision-skipping
// 8. OverlayStore.updatePointPosition dataIndex sync when timestamp is present
// 9. 1-frame unthrottled drag + GPU canvas + zero-reflow DOM style guards + cached target rect
// 10. Fixed weak/strong magnet snapping (pixel distance, bounds & Ctrl/Meta bypass)
// 11. Drag-to-draw no-pan support + semantic hover/press resize/grab cursor mapping
// 12. Fast batched zoomed-out CandleBarView rendering (barSpace < 2)
// 13. O(1) incremental built-in VOL indicator calc on live updateData ticks
// 14. Cached ChartImp._measurePaneWidth container width (eliminates forced reflow on ticks/scroll/zoom)

export const MIN_BAR_SPACE = 0.25;
export const MAX_BAR_SPACE = 50;

function applyPatch(source, original, replacement, label) {
  if (source.includes(replacement)) {
    return source;
  }
  const parts = source.split(original);
  if (parts.length !== 2) {
    throw new Error(`KLineCharts ${label} changed; review the patch before building.`);
  }
  return parts[0] + replacement + parts[1];
}

export function patchKLineCharts(source) {
  let out = source.replaceAll('\r\n', '\n');

  // 1a. Preserve double-clicks while accepting rapid separate anchor clicks.
  out = applyPatch(
    out,
    `            if (manhattanDistance < 5 /* ManhattanDistance.DoubleClick */ && !this._cancelClick) {
                this._processEvent(compatEvent, this._handler.mouseDoubleClickEvent);
            }
            this._resetClickTimeout();`,
    `            if (!this._cancelClick) {
                this._processEvent(compatEvent, manhattanDistance < 5 /* ManhattanDistance.DoubleClick */
                    ? this._handler.mouseDoubleClickEvent : this._handler.mouseClickEvent);
            }
            this._resetClickTimeout();`,
    'mouse handler (rapid-anchor)'
  );

  // 1b. Fixed-anchor tools treat double-click as one more anchor; path/polyline complete on double-click.
  out = applyPatch(
    out,
    `                if (overlay.isDrawing() && progressInstancePaneId === paneId) {
                    overlay.forceComplete();`,
    `                if (overlay.isDrawing() && progressInstancePaneId === paneId) {
                    if (overlay.name === 'localPath' || overlay.name === 'localPolyline') {
                        if (overlay.points.length > overlay.currentStep - 1) overlay.points.length = Math.max(0, overlay.currentStep - 1);
                        overlay.forceComplete();
                    } else {
                        overlay.eventMoveForDrawing(_this._coordinateToPoint(overlay, event));
                        overlay.nextStep();
                    }`,
    'drawing double-click handler (fixed-anchor)'
  );

  // 1c. Restoring fewer anchors on localPath/localPolyline must not resume drawing.
  out = applyPatch(
    out,
    `            if (points.length >= this.totalStep - 1) {
                this.currentStep = OVERLAY_DRAW_STEP_FINISHED;
                repeatTotalStep = this.totalStep - 1;
            }`,
    `            if (points.length >= this.totalStep - 1 || this.name === 'localPath' || this.name === 'localPolyline') {
                this.currentStep = OVERLAY_DRAW_STEP_FINISHED;
                repeatTotalStep = points.length;
            }`,
    'setPoints (path-restore)'
  );

  // 2. Wider zoom-out range across multi-thousand-bar history.
  out = applyPatch(
    out,
    `var BarSpaceLimitConstants = {
    MIN: 1,
    MAX: 50
};`,
    `var BarSpaceLimitConstants = {
    MIN: ${MIN_BAR_SPACE},
    MAX: ${MAX_BAR_SPACE}
};`,
    'BarSpaceLimitConstants'
  );

  // 3. Sub-pixel X coordinate precision (eliminates 1px pan/zoom jitter and anchor collapse).
  out = applyPatch(
    out,
    `    TimeScaleStore.prototype.dataIndexToCoordinate = function (dataIndex) {
        var dataCount = this._chartStore.getDataList().length;
        var deltaFromRight = dataCount + this._lastBarRightSideDiffBarCount - dataIndex;
        // return Math.floor(this._totalBarSpace - (deltaFromRight - 0.5) * this._barSpace) - 0.5
        return Math.floor(this._totalBarSpace - (deltaFromRight - 0.5) * this._barSpace);
    };`,
    `    TimeScaleStore.prototype.dataIndexToCoordinate = function (dataIndex) {
        var dataCount = this._chartStore.getDataList().length;
        var deltaFromRight = dataCount + this._lastBarRightSideDiffBarCount - dataIndex;
        return this._totalBarSpace - (deltaFromRight - 0.5) * this._barSpace;
    };`,
    'TimeScaleStore.dataIndexToCoordinate (sub-pixel)'
  );

  // 4. drawRect: never drop borders on thin boxes (w <= borderSize * 2 || h <= borderSize * 2).
  out = applyPatch(
    out,
    `        rects.forEach(function (_a) {
            var x = _a.x, y = _a.y, w = _a.width, h = _a.height;
            if (w > borderSize * 2 && h > borderSize * 2) {
                ctx.beginPath();
                draw.call(ctx, x + correction_1, y + correction_1, w - doubleCorrection_1, h - doubleCorrection_1, r);
                ctx.closePath();
                ctx.stroke();
            }
            else {
                if (!solid) {
                    ctx.fillRect(x, y, w, h);
                }
            }
        });`,
    `        rects.forEach(function (_a) {
            var rawX = _a.x, rawY = _a.y, rawW = _a.width, rawH = _a.height;
            var rx = rawW < 0 ? rawX + rawW : rawX;
            var ry = rawH < 0 ? rawY + rawH : rawY;
            var rw = Math.abs(rawW);
            var rh = Math.abs(rawH);
            if (rw > borderSize * 2 && rh > borderSize * 2) {
                ctx.beginPath();
                draw.call(ctx, rx + correction_1, ry + correction_1, rw - doubleCorrection_1, rh - doubleCorrection_1, r);
                ctx.closePath();
                ctx.stroke();
            }
            else if (rw > borderSize && rh > borderSize) {
                ctx.beginPath();
                draw.call(ctx, rx + correction_1, ry + correction_1, Math.max(0, rw - doubleCorrection_1), Math.max(0, rh - doubleCorrection_1), r);
                ctx.closePath();
                ctx.stroke();
            }
            else if (rw <= borderSize && rh > borderSize) {
                var cx = rx + rw / 2;
                ctx.beginPath();
                ctx.moveTo(cx, ry);
                ctx.lineTo(cx, ry + rh);
                ctx.stroke();
                ctx.closePath();
            }
            else if (rh <= borderSize && rw > borderSize) {
                var cy = ry + rh / 2;
                ctx.beginPath();
                ctx.moveTo(rx, cy);
                ctx.lineTo(rx + rw, cy);
                ctx.stroke();
                ctx.closePath();
            }
            else {
                var mw = Math.max(1, borderSize, rw);
                var mh = Math.max(1, borderSize, rh);
                ctx.fillRect(rx + (rw - mw) / 2, ry + (rh - mh) / 2, mw, mh);
            }
        });`,
    'drawRect (thin-box border fallback)'
  );

  // 5. horizontalRayLine: determine direction from points timestamp/dataIndex and clip to viewport.
  out = applyPatch(
    out,
    `    createPointFigures: function (_a) {
        var coordinates = _a.coordinates, bounding = _a.bounding;
        var coordinate = { x: 0, y: coordinates[0].y };
        if (isValid(coordinates[1]) && coordinates[0].x < coordinates[1].x) {
            coordinate.x = bounding.width;
        }
        return [
            {
                type: 'line',
                attrs: { coordinates: [coordinates[0], coordinate] }
            }
        ];
    },`,
    `    createPointFigures: function (_a) {
        var coordinates = _a.coordinates, bounding = _a.bounding, overlay = _a.overlay;
        var points = overlay && overlay.points;
        var toRight = false;
        if (points && points.length > 1 && isNumber(points[0].timestamp) && isNumber(points[1].timestamp) && points[0].timestamp !== points[1].timestamp) {
            toRight = points[1].timestamp > points[0].timestamp;
        }
        else if (points && points.length > 1 && isNumber(points[0].dataIndex) && isNumber(points[1].dataIndex) && points[0].dataIndex !== points[1].dataIndex) {
            toRight = points[1].dataIndex > points[0].dataIndex;
        }
        else if (isValid(coordinates[1])) {
            toRight = coordinates[1].x >= coordinates[0].x;
        }
        var y = coordinates[0].y;
        var startX = coordinates[0].x;
        var endX = toRight ? bounding.width : 0;
        if (toRight) {
            if (startX > bounding.width) {
                return [];
            }
            if (startX < 0) {
                startX = 0;
            }
        }
        else {
            if (startX < 0) {
                return [];
            }
            if (startX > bounding.width) {
                startX = bounding.width;
            }
        }
        return [
            {
                type: 'line',
                attrs: { coordinates: [{ x: startX, y: y }, { x: endX, y: y }] }
            }
        ];
    },`,
    'horizontalRayLine (timestamp direction & clipping)'
  );

  // 6a. rayLine: Liang-Barsky viewport clipping & anti-collapse guard.
  out = applyPatch(
    out,
    `function getRayLine(coordinates, bounding) {
    if (coordinates.length > 1) {
        var coordinate = void 0;
        if (coordinates[0].x === coordinates[1].x && coordinates[0].y !== coordinates[1].y) {
            if (coordinates[0].y < coordinates[1].y) {
                coordinate = {
                    x: coordinates[0].x,
                    y: bounding.height
                };
            }
            else {
                coordinate = {
                    x: coordinates[0].x,
                    y: 0
                };
            }
        }
        else if (coordinates[0].x > coordinates[1].x) {
            coordinate = {
                x: 0,
                y: getLinearYFromCoordinates(coordinates[0], coordinates[1], { x: 0, y: coordinates[0].y })
            };
        }
        else {
            coordinate = {
                x: bounding.width,
                y: getLinearYFromCoordinates(coordinates[0], coordinates[1], { x: bounding.width, y: coordinates[0].y })
            };
        }
        return { coordinates: [coordinates[0], coordinate] };
    }
    return [];
}
var rayLine = {
    name: 'rayLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: function (_a) {
        var coordinates = _a.coordinates, bounding = _a.bounding;
        return [
            {
                type: 'line',
                attrs: getRayLine(coordinates, bounding)
            }
        ];
    }
};`,
    `function clipLineToBounding(p0, p1, bounding, mode) {
    var dx = p1.x - p0.x;
    var dy = p1.y - p0.y;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
        return null;
    }
    var pad = 2;
    var minX = -pad;
    var maxX = bounding.width + pad;
    var minY = -pad;
    var maxY = bounding.height + pad;
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) {
        if (p0.x < minX || p0.x > maxX || p0.y < minY || p0.y > maxY) {
            return null;
        }
        return [{ x: p0.x, y: p0.y }, { x: p0.x + 1, y: p0.y }];
    }
    var t0 = (mode === true || mode === 'ray' || mode === 'segment') ? 0 : -Infinity;
    var t1 = mode === 'segment' ? 1 : Infinity;
    var checks = [
        [-dx, p0.x - minX],
        [dx, maxX - p0.x],
        [-dy, p0.y - minY],
        [dy, maxY - p0.y]
    ];
    for (var i = 0; i < 4; i++) {
        var p = checks[i][0];
        var q = checks[i][1];
        if (Math.abs(p) < 1e-12) {
            if (q < 0) {
                return null;
            }
        }
        else {
            var r = q / p;
            if (p < 0) {
                if (r > t1) {
                    return null;
                }
                if (r > t0) {
                    t0 = r;
                }
            }
            else {
                if (r < t0) {
                    return null;
                }
                if (r < t1) {
                    t1 = r;
                }
            }
        }
    }
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t0 > t1) {
        return null;
    }
    return [
        { x: p0.x + t0 * dx, y: p0.y + t0 * dy },
        { x: p0.x + t1 * dx, y: p0.y + t1 * dy }
    ];
}
function resolveDegenerateDirection(p0, p1, points) {
    if (Math.abs(p1.x - p0.x) < 1e-9 && points && points.length > 1) {
        var dir = 0;
        if (isNumber(points[0].timestamp) && isNumber(points[1].timestamp) && points[0].timestamp !== points[1].timestamp) {
            dir = points[1].timestamp > points[0].timestamp ? 1 : -1;
        }
        else if (isNumber(points[0].dataIndex) && isNumber(points[1].dataIndex) && points[0].dataIndex !== points[1].dataIndex) {
            dir = points[1].dataIndex > points[0].dataIndex ? 1 : -1;
        }
        if (dir !== 0 && Math.abs(p1.y - p0.y) < 1e-9) {
            return { x: p0.x + dir, y: p0.y };
        }
    }
    return p1;
}
function getRayLine(coordinates, bounding, points) {
    if (coordinates.length > 1) {
        var p0 = coordinates[0];
        var p1 = resolveDegenerateDirection(p0, coordinates[1], points);
        var clipped = clipLineToBounding(p0, p1, bounding, 'ray');
        if (clipped !== null) {
            return { coordinates: clipped };
        }
    }
    return [];
}
var rayLine = {
    name: 'rayLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: function (_a) {
        var coordinates = _a.coordinates, bounding = _a.bounding, overlay = _a.overlay;
        var attrs = getRayLine(coordinates, bounding, overlay && overlay.points);
        return Array.isArray(attrs) && attrs.length === 0 ? [] : [
            {
                type: 'line',
                attrs: attrs
            }
        ];
    }
};`,
    'rayLine (Liang-Barsky clipping)'
  );

  // 6b. segment: clip off-screen anchor coordinates to viewport while keeping sub-pixel segments visible.
  out = applyPatch(
    out,
    `var segment = {
    name: 'segment',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: function (_a) {
        var coordinates = _a.coordinates;
        if (coordinates.length === 2) {
            return [
                {
                    type: 'line',
                    attrs: { coordinates: coordinates }
                }
            ];
        }
        return [];
    }
};`,
    `var segment = {
    name: 'segment',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: function (_a) {
        var coordinates = _a.coordinates, bounding = _a.bounding;
        if (coordinates.length === 2) {
            var clipped = bounding ? clipLineToBounding(coordinates[0], coordinates[1], bounding, 'segment') : coordinates;
            if (clipped !== null) {
                return [
                    {
                        type: 'line',
                        attrs: { coordinates: clipped }
                    }
                ];
            }
        }
        return [];
    }
};`,
    'segment (Liang-Barsky clipping)'
  );

  // 6c. straightLine: Liang-Barsky viewport clipping & anti-collapse guard.
  out = applyPatch(
    out,
    `var straightLine = {
    name: 'straightLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: function (_a) {
        var coordinates = _a.coordinates, bounding = _a.bounding;
        if (coordinates.length === 2) {
            if (coordinates[0].x === coordinates[1].x) {
                return [
                    {
                        type: 'line',
                        attrs: {
                            coordinates: [
                                {
                                    x: coordinates[0].x,
                                    y: 0
                                }, {
                                    x: coordinates[0].x,
                                    y: bounding.height
                                }
                            ]
                        }
                    }
                ];
            }
            return [
                {
                    type: 'line',
                    attrs: {
                        coordinates: [
                            {
                                x: 0,
                                y: getLinearYFromCoordinates(coordinates[0], coordinates[1], { x: 0, y: coordinates[0].y })
                            }, {
                                x: bounding.width,
                                y: getLinearYFromCoordinates(coordinates[0], coordinates[1], { x: bounding.width, y: coordinates[0].y })
                            }
                        ]
                    }
                }
            ];
        }
        return [];
    }
};`,
    `var straightLine = {
    name: 'straightLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: function (_a) {
        var coordinates = _a.coordinates, bounding = _a.bounding, overlay = _a.overlay;
        if (coordinates.length === 2) {
            var p0 = coordinates[0];
            var p1 = resolveDegenerateDirection(p0, coordinates[1], overlay && overlay.points);
            var clipped = clipLineToBounding(p0, p1, bounding, false);
            if (clipped !== null) {
                return [
                    {
                        type: 'line',
                        attrs: {
                            coordinates: clipped
                        }
                    }
                ];
            }
        }
        return [];
    }
};`,
    'straightLine (Liang-Barsky clipping)'
  );

  // 7. OverlayStore.updatePointPosition: keep point.dataIndex synchronized when point.timestamp is present.
  out = applyPatch(
    out,
    `    OverlayStore.prototype.updatePointPosition = function (dataChangeLength, type) {
        if (dataChangeLength > 0) {
            var dataList_1 = this._chartStore.getDataList();
            this._instances.forEach(function (overlays) {
                overlays.forEach(function (o) {
                    var points = o.points;
                    points.forEach(function (point) {
                        if (!isValid(point.timestamp) && isValid(point.dataIndex)) {
                            if (type === LoadDataType.Forward) {
                                point.dataIndex = point.dataIndex + dataChangeLength;
                            }
                            var data = dataList_1[point.dataIndex];
                            point.timestamp = data === null || data === void 0 ? void 0 : data.timestamp;
                        }
                    });
                });
            });
        }
    };`,
    `    OverlayStore.prototype.updatePointPosition = function (dataChangeLength, type) {
        if (dataChangeLength > 0) {
            var dataList_1 = this._chartStore.getDataList();
            var timeScaleStore_1 = this._chartStore.getTimeScaleStore();
            var syncOverlayPoints = function (o) {
                if (!o || !Array.isArray(o.points)) {
                    return;
                }
                o.points.forEach(function (point) {
                    if (isNumber(point.timestamp)) {
                        var nextIndex = timeScaleStore_1.timestampToDataIndex(point.timestamp);
                        if (isNumber(nextIndex)) {
                            point.dataIndex = nextIndex;
                        }
                        else if (type === LoadDataType.Forward && isNumber(point.dataIndex)) {
                            point.dataIndex = point.dataIndex + dataChangeLength;
                        }
                    }
                    else if (!isValid(point.timestamp) && isValid(point.dataIndex)) {
                        if (type === LoadDataType.Forward) {
                            point.dataIndex = point.dataIndex + dataChangeLength;
                        }
                        var data = dataList_1[point.dataIndex];
                        point.timestamp = data === null || data === void 0 ? void 0 : data.timestamp;
                    }
                });
            };
            this._instances.forEach(function (overlays) {
                overlays.forEach(syncOverlayPoints);
            });
            if (this._progressInstanceInfo && this._progressInstanceInfo.instance) {
                syncOverlayPoints(this._progressInstanceInfo.instance);
            }
        }
    };`,
    'OverlayStore.updatePointPosition (timestamp dataIndex sync)'
  );

  // 8a. Preserve modifier keys on compat mouse events (enables Ctrl/Meta magnet bypass),
  // cache _target.getBoundingClientRect() to avoid forced layouts during 250Hz mousemove/wheel,
  // and unthrottle SeparatorWidget drag so all drags run at 1-frame Canvas-rAF latency.
  out = applyPatch(
    out,
    `        this._mousePressed = false;
        this._lastTouchEventTimeStamp = 0;`,
    `        this._mousePressed = false;
        this._cachedTargetRect = null;
        this._cachedTargetRectTime = 0;
        this._unsubscribeRectCache = null;
        this._lastTouchEventTimeStamp = 0;`,
    'SyntheticEvent constructor (target rect cache)'
  );

  out = applyPatch(
    out,
    `        this._clearLongTapTimeout();
        this._resetClickTimeout();`,
    `        if (this._unsubscribeRectCache !== null) {
            this._unsubscribeRectCache();
            this._unsubscribeRectCache = null;
        }
        this._cachedTargetRect = null;
        this._cachedTargetRectTime = 0;
        this._clearLongTapTimeout();
        this._resetClickTimeout();`,
    'SyntheticEvent destroy (rect cache cleanup)'
  );

  out = applyPatch(
    out,
    `        this._target.addEventListener('mouseenter', this._mouseEnterHandler.bind(this));
        // Do not show context menu when something went wrong`,
    `        var invalidateRect = function () {
            _this._cachedTargetRect = null;
            _this._cachedTargetRectTime = 0;
        };
        var rectWin = typeof window !== 'undefined' ? window : null;
        var rectObserver = null;
        if (rectWin && isFunction(rectWin.addEventListener)) {
            rectWin.addEventListener('resize', invalidateRect, { passive: true });
            rectWin.addEventListener('scroll', invalidateRect, { capture: true, passive: true });
        }
        if (typeof ResizeObserver === 'function' && _this._target) {
            try {
                rectObserver = new ResizeObserver(invalidateRect);
                rectObserver.observe(_this._target);
            }
            catch (_e) {
                rectObserver = null;
            }
        }
        this._unsubscribeRectCache = function () {
            if (rectWin && isFunction(rectWin.removeEventListener)) {
                rectWin.removeEventListener('resize', invalidateRect);
                rectWin.removeEventListener('scroll', invalidateRect, { capture: true });
            }
            if (rectObserver !== null) {
                rectObserver.disconnect();
                rectObserver = null;
            }
        };
        this._target.addEventListener('mouseenter', this._mouseEnterHandler.bind(this));
        // Do not show context menu when something went wrong`,
    'SyntheticEvent._init (rect cache invalidators)'
  );

  out = applyPatch(
    out,
    `    SyntheticEvent.prototype._mouseDownHandler = function (downEvent) {
        if (downEvent.button === 2 /* MouseEventButton.Right */) {`,
    `    SyntheticEvent.prototype._mouseDownHandler = function (downEvent) {
        this._cachedTargetRect = null;
        this._cachedTargetRectTime = 0;
        if (downEvent.button === 2 /* MouseEventButton.Right */) {`,
    'SyntheticEvent._mouseDownHandler (refresh rect on click)'
  );

  out = applyPatch(
    out,
    `    SyntheticEvent.prototype._touchStartHandler = function (downEvent) {
        if (this._activeTouchId !== null) {`,
    `    SyntheticEvent.prototype._touchStartHandler = function (downEvent) {
        this._cachedTargetRect = null;
        this._cachedTargetRectTime = 0;
        if (this._activeTouchId !== null) {`,
    'SyntheticEvent._touchStartHandler (refresh rect on touch)'
  );

  out = applyPatch(
    out,
    `        var eventLike = touch !== null && touch !== void 0 ? touch : event;
        var box = (_a = this._target.getBoundingClientRect()) !== null && _a !== void 0 ? _a : { left: 0, top: 0 };
        return {
            x: eventLike.clientX - box.left,
            y: eventLike.clientY - box.top,
            pageX: eventLike.pageX,
            pageY: eventLike.pageY,
            isTouch: !event.type.startsWith('mouse') && event.type !== 'contextmenu' && event.type !== 'click' && event.type !== 'wheel',`,
    `        var eventLike = touch !== null && touch !== void 0 ? touch : event;
        var rectNow = typeof performance !== 'undefined' && isFunction(performance.now) ? performance.now() : Date.now();
        if (!this._cachedTargetRect || (rectNow - (this._cachedTargetRectTime || 0)) > 250) {
            this._cachedTargetRect = (_a = this._target.getBoundingClientRect()) !== null && _a !== void 0 ? _a : { left: 0, top: 0 };
            this._cachedTargetRectTime = rectNow;
        }
        var box = this._cachedTargetRect;
        return {
            x: eventLike.clientX - box.left,
            y: eventLike.clientY - box.top,
            pageX: eventLike.pageX,
            pageY: eventLike.pageY,
            ctrlKey: Boolean(event.ctrlKey),
            metaKey: Boolean(event.metaKey),
            shiftKey: Boolean(event.shiftKey),
            altKey: Boolean(event.altKey),
            isTouch: !event.type.startsWith('mouse') && event.type !== 'contextmenu' && event.type !== 'click' && event.type !== 'wheel',`,
    'SyntheticEvent._makeCompatEvent (cached rect & modifier keys)'
  );

  // 12. Fast batched zoomed-out CandleBarView rendering (barSpace < 2): eliminates ~10k Figure allocations & strokes per frame over 4,800 bars.
  out = applyPatch(
    out,
    `            var yAxis_1 = pane.getAxisComponent();
            this.eachChildren(function (data, barSpace) {`,
    `            var yAxis_1 = pane.getAxisComponent();
            var currentBarSpace = chartStore.getTimeScaleStore().getBarSpace();
            if (candleBarOptions.type === CandleType.CandleSolid && currentBarSpace.bar < 2) {
                var visibleList = chartStore.getVisibleDataList();
                var barStyles = candleBarOptions.styles;
                var lastFill = '';
                if (currentBarSpace.bar < 1) {
                    var hasCol = false;
                    var colX = 0;
                    var colMinY = Infinity;
                    var colMaxY = -Infinity;
                    var colColor = barStyles.noChangeColor;
                    for (var vi = 0; vi < visibleList.length; vi++) {
                        var item = visibleList[vi];
                        var kd = item.data;
                        if (!isValid(kd)) {
                            continue;
                        }
                        var px = Math.floor(item.x);
                        var hy = yAxis_1.convertToPixel(kd.high);
                        var ly = yAxis_1.convertToPixel(kd.low);
                        var topY = hy < ly ? hy : ly;
                        var botY = hy < ly ? ly : hy;
                        var c = kd.close > kd.open ? barStyles.upColor : (kd.close < kd.open ? barStyles.downColor : barStyles.noChangeColor);
                        if (hasCol && px === colX) {
                            if (topY < colMinY) {
                                colMinY = topY;
                            }
                            if (botY > colMaxY) {
                                colMaxY = botY;
                            }
                            colColor = c;
                        }
                        else {
                            if (hasCol) {
                                if (lastFill !== colColor) {
                                    ctx.fillStyle = colColor;
                                    lastFill = colColor;
                                }
                                ctx.fillRect(colX, colMinY, 1, Math.max(1, colMaxY - colMinY));
                            }
                            hasCol = true;
                            colX = px;
                            colMinY = topY;
                            colMaxY = botY;
                            colColor = c;
                        }
                    }
                    if (hasCol) {
                        if (lastFill !== colColor) {
                            ctx.fillStyle = colColor;
                        }
                        ctx.fillRect(colX, colMinY, 1, Math.max(1, colMaxY - colMinY));
                    }
                }
                else {
                    for (var vi2 = 0; vi2 < visibleList.length; vi2++) {
                        var item2 = visibleList[vi2];
                        var kd2 = item2.data;
                        if (!isValid(kd2)) {
                            continue;
                        }
                        var hy2 = yAxis_1.convertToPixel(kd2.high);
                        var ly2 = yAxis_1.convertToPixel(kd2.low);
                        var topY2 = hy2 < ly2 ? hy2 : ly2;
                        var botY2 = hy2 < ly2 ? ly2 : hy2;
                        var bodyCol = kd2.close > kd2.open ? barStyles.upColor : (kd2.close < kd2.open ? barStyles.downColor : barStyles.noChangeColor);
                        var wickCol = kd2.close > kd2.open ? barStyles.upWickColor : (kd2.close < kd2.open ? barStyles.downWickColor : barStyles.noChangeWickColor);
                        if (lastFill !== wickCol) {
                            ctx.fillStyle = wickCol;
                            lastFill = wickCol;
                        }
                        ctx.fillRect(item2.x, topY2, 1, Math.max(1, botY2 - topY2));
                        if (bodyCol !== wickCol) {
                            var oy2 = yAxis_1.convertToPixel(kd2.open);
                            var cy2 = yAxis_1.convertToPixel(kd2.close);
                            var bTop = oy2 < cy2 ? oy2 : cy2;
                            var bBot = oy2 < cy2 ? cy2 : oy2;
                            ctx.fillStyle = bodyCol;
                            lastFill = bodyCol;
                            ctx.fillRect(item2.x, bTop, 1, Math.max(1, bBot - bTop));
                        }
                    }
                }
                return;
            }
            this.eachChildren(function (data, barSpace) {`,
    'CandleBarView.drawImp (fast batched zoomed-out rendering)'
  );

  out = applyPatch(
    out,
    `        _this._pressedMouseMoveEvent = throttle(_this._pressedTouchMouseMoveEvent, 20);`,
    `        _this._pressedMouseMoveEvent = _this._pressedTouchMouseMoveEvent;`,
    'SeparatorWidget._pressedMouseMoveEvent (unthrottle 20ms drag)'
  );

  // 10. Fix _coordinateToPoint magnet snapping:
  // - Skip magnet in right blank margin / pre-history (barIndex outside [0, dataList.length - 1]).
  // - Skip magnet when Ctrl/Meta is held (TradingView temporary magnet bypass).
  // - WeakMagnet: snap to nearest OHLC only when pixel distance <= modeSensitivity (fixes below-low sign bug & tall-candle snap).
  // - StrongMagnet: snap to nearest pixel-distance OHLC on hovered bar.
  out = applyPatch(
    out,
    `        if (this.coordinateToPointValueFlag()) {
            var yAxis = pane.getAxisComponent();
            var value = yAxis.convertFromPixel(coordinate.y);
            if (overlay.mode !== OverlayMode.Normal && paneId === PaneIdConstants.CANDLE && isNumber(point.dataIndex)) {
                var kLineData = timeScaleStore.getDataByDataIndex(point.dataIndex);
                if (kLineData !== null) {
                    var modeSensitivity = overlay.modeSensitivity;
                    if (value > kLineData.high) {
                        if (overlay.mode === OverlayMode.WeakMagnet) {
                            var highY = yAxis.convertToPixel(kLineData.high);
                            var buffValue = yAxis.convertFromPixel(highY - modeSensitivity);
                            if (value < buffValue) {
                                value = kLineData.high;
                            }
                        }
                        else {
                            value = kLineData.high;
                        }
                    }
                    else if (value < kLineData.low) {
                        if (overlay.mode === OverlayMode.WeakMagnet) {
                            var lowY = yAxis.convertToPixel(kLineData.low);
                            var buffValue = yAxis.convertFromPixel(lowY - modeSensitivity);
                            if (value > buffValue) {
                                value = kLineData.low;
                            }
                        }
                        else {
                            value = kLineData.low;
                        }
                    }
                    else {
                        var max = Math.max(kLineData.open, kLineData.close);
                        var min = Math.min(kLineData.open, kLineData.close);
                        if (value > max) {
                            if (value - max < kLineData.high - value) {
                                value = max;
                            }
                            else {
                                value = kLineData.high;
                            }
                        }
                        else if (value < min) {
                            if (value - kLineData.low < min - value) {
                                value = kLineData.low;
                            }
                            else {
                                value = min;
                            }
                        }
                        else if (max - value < value - min) {
                            value = max;
                        }
                        else {
                            value = min;
                        }
                    }
                }
            }
            point.value = value;
        }`,
    `        if (this.coordinateToPointValueFlag()) {
            var yAxis = pane.getAxisComponent();
            var value = yAxis.convertFromPixel(coordinate.y);
            var bypassMagnet = Boolean(coordinate && (coordinate.ctrlKey || coordinate.metaKey));
            if (!bypassMagnet && overlay.mode !== OverlayMode.Normal && paneId === PaneIdConstants.CANDLE && isNumber(point.dataIndex)) {
                var dataList = chart.getChartStore().getDataList();
                var barIndex = Math.round(point.dataIndex);
                if (barIndex >= 0 && barIndex < dataList.length) {
                    var kLineData = dataList[barIndex];
                    if (isValid(kLineData)) {
                        var candidates = [kLineData.open, kLineData.high, kLineData.low, kLineData.close];
                        var bestPrice = null;
                        var bestDist = Infinity;
                        for (var ci = 0; ci < candidates.length; ci++) {
                            var cand = candidates[ci];
                            if (!isNumber(cand)) {
                                continue;
                            }
                            var candY = yAxis.convertToPixel(cand);
                            if (!isNumber(candY)) {
                                continue;
                            }
                            var dist = Math.abs(coordinate.y - candY);
                            if (dist < bestDist) {
                                bestDist = dist;
                                bestPrice = cand;
                            }
                        }
                        if (bestPrice !== null) {
                            if (overlay.mode === OverlayMode.WeakMagnet) {
                                var sensitivity = isNumber(overlay.modeSensitivity) ? overlay.modeSensitivity : 8;
                                if (bestDist <= sensitivity) {
                                    value = bestPrice;
                                }
                            }
                            else {
                                value = bestPrice;
                            }
                        }
                    }
                }
            }
            point.value = value;
        }`,
    'OverlayView._coordinateToPoint (magnet snapping)'
  );

  // 11. Drag-to-draw no-pan support + semantic hover/press resize/grab cursor feedback.
  out = applyPatch(
    out,
    `var OverlayView = /** @class */ (function (_super) {`,
    `function resolveOverlayCursor(overlay, figureType, figureKey, pressed) {
    if (!overlay) {
        return 'crosshair';
    }
    if (typeof overlay.isDrawing === 'function' && overlay.isDrawing()) {
        return 'crosshair';
    }
    if (overlay.lock) {
        return 'default';
    }
    var key = typeof figureKey === 'string' ? figureKey : '';
    if (key === 'rectangle-nw' || key === 'rectangle-se') {
        return 'nwse-resize';
    }
    if (key === 'rectangle-ne' || key === 'rectangle-sw') {
        return 'nesw-resize';
    }
    if (key === 'rectangle-n' || key === 'rectangle-s' ||
        key === 'position-target' || key === 'position-stop' ||
        key === 'position-target-handle' || key === 'position-stop-handle') {
        return 'ns-resize';
    }
    if (key === 'rectangle-w' || key === 'rectangle-e' ||
        key === 'position-width' || key === 'position-width-handle') {
        return 'ew-resize';
    }
    if (key === 'rectangle-center' || key === 'rectangle-body' ||
        key === 'position-entry' || key === 'position-body') {
        return pressed ? 'grabbing' : 'grab';
    }
    if (figureType === 1 /* EventOverlayInfoFigureType.Point */ ||
        figureType === 'point' ||
        key.endsWith('-handle') ||
        key.endsWith('-point') ||
        key.indexOf('point_') >= 0) {
        return 'move';
    }
    if (figureType === 2 /* EventOverlayInfoFigureType.Other */ || figureType === 'other') {
        return pressed ? 'grabbing' : 'grab';
    }
    return 'crosshair';
}
function setWidgetCursor(widget, cursor) {
    var container = widget && typeof widget.getContainer === 'function' ? widget.getContainer() : null;
    if (container && container.style && container.style.cursor !== cursor) {
        container.style.cursor = cursor;
    }
}
var OverlayView = /** @class */ (function (_super) {`,
    'OverlayView cursor helpers'
  );

  out = applyPatch(
    out,
    `    OverlayView.prototype._initEvent = function () {
        var _this = this;
        var pane = this.getWidget().getPane();
        var paneId = pane.getId();
        var overlayStore = pane.getChart().getChartStore().getOverlayStore();
        this.registerEvent('mouseMoveEvent', function (event) {
            var _a;
            var progressInstanceInfo = overlayStore.getProgressInstanceInfo();
            if (progressInstanceInfo !== null) {
                var overlay = progressInstanceInfo.instance;
                var progressInstancePaneId = progressInstanceInfo.paneId;
                if (overlay.isStart()) {
                    overlayStore.updateProgressInstanceInfo(paneId);
                    progressInstancePaneId = paneId;
                }
                var index = overlay.points.length - 1;
                var key = "".concat(OVERLAY_FIGURE_KEY_PREFIX, "point_").concat(index);
                if (overlay.isDrawing() && progressInstancePaneId === paneId) {
                    overlay.eventMoveForDrawing(_this._coordinateToPoint(progressInstanceInfo.instance, event));
                    (_a = overlay.onDrawing) === null || _a === void 0 ? void 0 : _a.call(overlay, __assign({ overlay: overlay, figureKey: key, figureIndex: index }, event));
                }
                return _this._figureMouseMoveEvent(overlay, 1 /* EventOverlayInfoFigureType.Point */, key, index, 0)(event);
            }
            overlayStore.setHoverInstanceInfo({
                paneId: paneId,
                instance: null, figureType: 0 /* EventOverlayInfoFigureType.None */, figureKey: '', figureIndex: -1, attrsIndex: -1
            }, event);
            return false;
        })`,
    `    OverlayView.prototype._initEvent = function () {
        var _this = this;
        var pane = this.getWidget().getPane();
        var paneId = pane.getId();
        var overlayStore = pane.getChart().getChartStore().getOverlayStore();
        this._drawDragStart = null;
        this.registerEvent('mouseDownEvent', function (event) {
            var progressInstanceInfo = overlayStore.getProgressInstanceInfo();
            if (progressInstanceInfo !== null && progressInstanceInfo.instance.isDrawing()) {
                _this._drawDragStart = {
                    x: event.x,
                    y: event.y,
                    pageX: event.pageX,
                    pageY: event.pageY,
                    ctrlKey: Boolean(event.ctrlKey),
                    metaKey: Boolean(event.metaKey),
                    shiftKey: Boolean(event.shiftKey),
                    altKey: Boolean(event.altKey),
                    paneId: paneId,
                    dragged: false,
                    slipped: false
                };
                setWidgetCursor(_this.getWidget(), 'crosshair');
                return true;
            }
            _this._drawDragStart = null;
            return false;
        }).registerEvent('mouseMoveEvent', function (event) {
            var _a;
            var progressInstanceInfo = overlayStore.getProgressInstanceInfo();
            if (progressInstanceInfo !== null) {
                var overlay = progressInstanceInfo.instance;
                var progressInstancePaneId = progressInstanceInfo.paneId;
                if (overlay.isStart()) {
                    overlayStore.updateProgressInstanceInfo(paneId);
                    progressInstancePaneId = paneId;
                }
                var index = overlay.points.length - 1;
                var key = "".concat(OVERLAY_FIGURE_KEY_PREFIX, "point_").concat(index);
                if (overlay.isDrawing() && progressInstancePaneId === paneId) {
                    overlay.eventMoveForDrawing(_this._coordinateToPoint(progressInstanceInfo.instance, event));
                    (_a = overlay.onDrawing) === null || _a === void 0 ? void 0 : _a.call(overlay, __assign({ overlay: overlay, figureKey: key, figureIndex: index }, event));
                }
                setWidgetCursor(_this.getWidget(), 'crosshair');
                return _this._figureMouseMoveEvent(overlay, 1 /* EventOverlayInfoFigureType.Point */, key, index, 0)(event);
            }
            overlayStore.setHoverInstanceInfo({
                paneId: paneId,
                instance: null, figureType: 0 /* EventOverlayInfoFigureType.None */, figureKey: '', figureIndex: -1, attrsIndex: -1
            }, event);
            if (pane.getChart().getChartStore().getTooltipStore().getActiveIcon() === null) {
                setWidgetCursor(_this.getWidget(), 'crosshair');
            }
            return false;
        })`,
    'OverlayView._initEvent (mouseDown + cursor + draw drag)'
  );

  out = applyPatch(
    out,
    `        }).registerEvent('mouseUpEvent', function (event) {
            var _a;
            var _b = overlayStore.getPressedInstanceInfo(), instance = _b.instance, figureIndex = _b.figureIndex, figureKey = _b.figureKey;
            if (instance !== null) {
                (_a = instance.onPressedMoveEnd) === null || _a === void 0 ? void 0 : _a.call(instance, __assign({ overlay: instance, figureKey: figureKey, figureIndex: figureIndex }, event));
            }
            overlayStore.setPressedInstanceInfo({
                paneId: paneId,
                instance: null, figureType: 0 /* EventOverlayInfoFigureType.None */, figureKey: '', figureIndex: -1, attrsIndex: -1
            });
            return false;
        }).registerEvent('pressedMouseMoveEvent', function (event) {
            var _a, _b;
            var _c = overlayStore.getPressedInstanceInfo(), instance = _c.instance, figureType = _c.figureType, figureIndex = _c.figureIndex, figureKey = _c.figureKey;
            if (instance !== null) {
                if (!instance.lock) {
                    if (!((_b = (_a = instance.onPressedMoving) === null || _a === void 0 ? void 0 : _a.call(instance, __assign({ overlay: instance, figureIndex: figureIndex, figureKey: figureKey }, event))) !== null && _b !== void 0 ? _b : false)) {
                        var point = _this._coordinateToPoint(instance, event);
                        if (figureType === 1 /* EventOverlayInfoFigureType.Point */) {
                            instance.eventPressedPointMove(point, figureIndex);
                        }
                        else {
                            instance.eventPressedOtherMove(point, _this.getWidget().getPane().getChart().getChartStore().getTimeScaleStore());
                        }
                    }
                }
                return true;
            }
            return false;
        });`,
    `        }).registerEvent('mouseUpEvent', function (event) {
            var _a, _d, _e;
            var drawDrag = _this._drawDragStart;
            _this._drawDragStart = null;
            var progressInstanceInfo = overlayStore.getProgressInstanceInfo();
            if (drawDrag !== null && (drawDrag.dragged || drawDrag.slipped) && progressInstanceInfo !== null) {
                var drawOverlay = progressInstanceInfo.instance;
                var drawPaneId = progressInstanceInfo.paneId;
                if (drawOverlay.isStart()) {
                    overlayStore.updateProgressInstanceInfo(paneId, true);
                    drawPaneId = paneId;
                }
                if (drawOverlay.isDrawing() && drawPaneId === paneId) {
                    var idx = Math.max(0, drawOverlay.points.length - 1);
                    var drawKey = "".concat(OVERLAY_FIGURE_KEY_PREFIX, "point_").concat(idx);
                    drawOverlay.eventMoveForDrawing(_this._coordinateToPoint(drawOverlay, event));
                    (_d = drawOverlay.onDrawing) === null || _d === void 0 ? void 0 : _d.call(drawOverlay, __assign({ overlay: drawOverlay, figureKey: drawKey, figureIndex: idx }, event));
                    drawOverlay.nextStep();
                    if (!drawOverlay.isDrawing()) {
                        overlayStore.progressInstanceComplete();
                        (_e = drawOverlay.onDrawEnd) === null || _e === void 0 ? void 0 : _e.call(drawOverlay, __assign({ overlay: drawOverlay, figureKey: drawKey, figureIndex: idx }, event));
                    }
                    pane.getChart().updatePane(1 /* UpdateLevel.Overlay */);
                    return _this._figureMouseClickEvent(drawOverlay, 1 /* EventOverlayInfoFigureType.Point */, drawKey, idx, 0)(event);
                }
                return true;
            }
            var _b = overlayStore.getPressedInstanceInfo(), instance = _b.instance, figureIndex = _b.figureIndex, figureKey = _b.figureKey;
            if (instance !== null) {
                (_a = instance.onPressedMoveEnd) === null || _a === void 0 ? void 0 : _a.call(instance, __assign({ overlay: instance, figureKey: figureKey, figureIndex: figureIndex }, event));
            }
            overlayStore.setPressedInstanceInfo({
                paneId: paneId,
                instance: null, figureType: 0 /* EventOverlayInfoFigureType.None */, figureKey: '', figureIndex: -1, attrsIndex: -1
            });
            var hoverInfo = overlayStore.getHoverInstanceInfo();
            if (hoverInfo && hoverInfo.instance !== null && hoverInfo.paneId === paneId) {
                setWidgetCursor(_this.getWidget(), resolveOverlayCursor(hoverInfo.instance, hoverInfo.figureType, hoverInfo.figureKey, false));
            }
            else if (pane.getChart().getChartStore().getTooltipStore().getActiveIcon() === null) {
                setWidgetCursor(_this.getWidget(), 'crosshair');
            }
            return false;
        }).registerEvent('pressedMouseMoveEvent', function (event) {
            var _a, _b, _d, _e;
            var progressInstanceInfo = overlayStore.getProgressInstanceInfo();
            if (progressInstanceInfo !== null && progressInstanceInfo.instance.isDrawing()) {
                var drawOverlay = progressInstanceInfo.instance;
                var drawPaneId = progressInstanceInfo.paneId;
                if (_this._drawDragStart === null) {
                    _this._drawDragStart = {
                        x: event.x,
                        y: event.y,
                        pageX: event.pageX,
                        pageY: event.pageY,
                        ctrlKey: Boolean(event.ctrlKey),
                        metaKey: Boolean(event.metaKey),
                        shiftKey: Boolean(event.shiftKey),
                        altKey: Boolean(event.altKey),
                        paneId: paneId,
                        dragged: false,
                        slipped: false
                    };
                }
                var dist = Math.hypot(event.x - _this._drawDragStart.x, event.y - _this._drawDragStart.y);
                if (dist > 6) {
                    if (!_this._drawDragStart.dragged) {
                        _this._drawDragStart.dragged = true;
                        if (drawOverlay.isStart()) {
                            overlayStore.updateProgressInstanceInfo(paneId, true);
                            drawPaneId = paneId;
                            if (drawOverlay.totalStep > 2) {
                                var startIdx = Math.max(0, drawOverlay.points.length - 1);
                                var startKey = "".concat(OVERLAY_FIGURE_KEY_PREFIX, "point_").concat(startIdx);
                                drawOverlay.eventMoveForDrawing(_this._coordinateToPoint(drawOverlay, _this._drawDragStart));
                                (_d = drawOverlay.onDrawing) === null || _d === void 0 ? void 0 : _d.call(drawOverlay, __assign({ overlay: drawOverlay, figureKey: startKey, figureIndex: startIdx }, _this._drawDragStart));
                                drawOverlay.nextStep();
                            }
                        }
                    }
                    if (drawOverlay.isDrawing() && drawPaneId === paneId) {
                        var curIdx = Math.max(0, drawOverlay.points.length - 1);
                        var curKey = "".concat(OVERLAY_FIGURE_KEY_PREFIX, "point_").concat(curIdx);
                        drawOverlay.eventMoveForDrawing(_this._coordinateToPoint(drawOverlay, event));
                        (_e = drawOverlay.onDrawing) === null || _e === void 0 ? void 0 : _e.call(drawOverlay, __assign({ overlay: drawOverlay, figureKey: curKey, figureIndex: curIdx }, event));
                        pane.getChart().updatePane(1 /* UpdateLevel.Overlay */);
                    }
                }
                else {
                    _this._drawDragStart.slipped = true;
                }
                setWidgetCursor(_this.getWidget(), 'crosshair');
                return true;
            }
            var _c = overlayStore.getPressedInstanceInfo(), instance = _c.instance, figureType = _c.figureType, figureIndex = _c.figureIndex, figureKey = _c.figureKey;
            if (instance !== null) {
                setWidgetCursor(_this.getWidget(), resolveOverlayCursor(instance, figureType, figureKey, true));
                if (!instance.lock) {
                    if (!((_b = (_a = instance.onPressedMoving) === null || _a === void 0 ? void 0 : _a.call(instance, __assign({ overlay: instance, figureIndex: figureIndex, figureKey: figureKey }, event))) !== null && _b !== void 0 ? _b : false)) {
                        var point = _this._coordinateToPoint(instance, event);
                        if (figureType === 1 /* EventOverlayInfoFigureType.Point */) {
                            instance.eventPressedPointMove(point, figureIndex);
                        }
                        else {
                            instance.eventPressedOtherMove(point, _this.getWidget().getPane().getChart().getChartStore().getTimeScaleStore());
                        }
                    }
                }
                return true;
            }
            return false;
        });`,
    'OverlayView._initEvent (mouseUp + pressedMouseMove drag-draw & cursor)'
  );

  out = applyPatch(
    out,
    `    OverlayView.prototype._figureMouseMoveEvent = function (overlay, figureType, figureKey, figureIndex, attrsIndex) {
        var _this = this;
        return function (event) {
            var pane = _this.getWidget().getPane();
            var overlayStore = pane.getChart().getChartStore().getOverlayStore();
            overlayStore.setHoverInstanceInfo({ paneId: pane.getId(), instance: overlay, figureType: figureType, figureKey: figureKey, figureIndex: figureIndex, attrsIndex: attrsIndex }, event);
            return true;
        };
    };
    OverlayView.prototype._figureMouseDownEvent = function (overlay, figureType, figureKey, figureIndex, attrsIndex) {
        var _this = this;
        return function (event) {
            var _a;
            var pane = _this.getWidget().getPane();
            var paneId = pane.getId();
            var overlayStore = pane.getChart().getChartStore().getOverlayStore();
            overlay.startPressedMove(_this._coordinateToPoint(overlay, event));
            (_a = overlay.onPressedMoveStart) === null || _a === void 0 ? void 0 : _a.call(overlay, __assign({ overlay: overlay, figureIndex: figureIndex, figureKey: figureKey }, event));
            overlayStore.setPressedInstanceInfo({ paneId: paneId, instance: overlay, figureType: figureType, figureKey: figureKey, figureIndex: figureIndex, attrsIndex: attrsIndex });
            return true;
        };
    };`,
    `    OverlayView.prototype._figureMouseMoveEvent = function (overlay, figureType, figureKey, figureIndex, attrsIndex) {
        var _this = this;
        return function (event) {
            var pane = _this.getWidget().getPane();
            var overlayStore = pane.getChart().getChartStore().getOverlayStore();
            overlayStore.setHoverInstanceInfo({ paneId: pane.getId(), instance: overlay, figureType: figureType, figureKey: figureKey, figureIndex: figureIndex, attrsIndex: attrsIndex }, event);
            var pressed = overlayStore.getPressedInstanceInfo();
            if (!pressed || pressed.instance === null) {
                setWidgetCursor(_this.getWidget(), resolveOverlayCursor(overlay, figureType, figureKey, false));
            }
            return true;
        };
    };
    OverlayView.prototype._figureMouseDownEvent = function (overlay, figureType, figureKey, figureIndex, attrsIndex) {
        var _this = this;
        return function (event) {
            var _a;
            var pane = _this.getWidget().getPane();
            var paneId = pane.getId();
            var overlayStore = pane.getChart().getChartStore().getOverlayStore();
            overlay.startPressedMove(_this._coordinateToPoint(overlay, event));
            (_a = overlay.onPressedMoveStart) === null || _a === void 0 ? void 0 : _a.call(overlay, __assign({ overlay: overlay, figureIndex: figureIndex, figureKey: figureKey }, event));
            overlayStore.setPressedInstanceInfo({ paneId: paneId, instance: overlay, figureType: figureType, figureKey: figureKey, figureIndex: figureIndex, attrsIndex: attrsIndex });
            setWidgetCursor(_this.getWidget(), resolveOverlayCursor(overlay, figureType, figureKey, true));
            return true;
        };
    };`,
    'OverlayView._figureMouseMove/Down (hover & press cursor)'
  );

  out = applyPatch(
    out,
    `                case WidgetNameConstants.MAIN: {
                    var range = (_a = pane.getAxisComponent().getRange()) !== null && _a !== void 0 ? _a : null;
                    this._prevYAxisRange = range === null ? range : __assign({}, range);
                    this._startScrollCoordinate = { x: event_2.x, y: event_2.y };
                    this._chart.getChartStore().getTimeScaleStore().startScroll();
                    return widget.dispatchEvent('mouseDownEvent', event_2);
                }`,
    `                case WidgetNameConstants.MAIN: {
                    if (this._chart.getChartStore().getOverlayStore().isDrawing()) {
                        this._prevYAxisRange = null;
                        this._startScrollCoordinate = null;
                        return widget.dispatchEvent('mouseDownEvent', event_2);
                    }
                    var range = (_a = pane.getAxisComponent().getRange()) !== null && _a !== void 0 ? _a : null;
                    this._prevYAxisRange = range === null ? range : __assign({}, range);
                    this._startScrollCoordinate = { x: event_2.x, y: event_2.y };
                    this._chart.getChartStore().getTimeScaleStore().startScroll();
                    return widget.dispatchEvent('mouseDownEvent', event_2);
                }`,
    'Event.mouseDownEvent (no scroll start while drawing)'
  );

  out = applyPatch(
    out,
    `    Event.prototype.mouseLeaveEvent = function () {
        this._chart.getChartStore().getTooltipStore().setCrosshair();
        return true;
    };`,
    `    Event.prototype.mouseLeaveEvent = function () {
        var activeWidget = this._mouseMoveTriggerWidgetInfo && this._mouseMoveTriggerWidgetInfo.widget;
        if (activeWidget && activeWidget.getName() === WidgetNameConstants.MAIN) {
            setWidgetCursor(activeWidget, 'crosshair');
        }
        this._chart.getChartStore().getTooltipStore().setCrosshair();
        return true;
    };`,
    'Event.mouseLeaveEvent (cursor reset)'
  );

  // 7. fibonacciLine: anchor-span extent, viewport clipping, readable transparent labels & collision skipping.
  out = applyPatch(
    out,
    `var fibonacciLine = {
    name: 'fibonacciLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: function (_a) {
        var _b;
        var coordinates = _a.coordinates, bounding = _a.bounding, overlay = _a.overlay, precision = _a.precision, thousandsSeparator = _a.thousandsSeparator, decimalFoldThreshold = _a.decimalFoldThreshold, yAxis = _a.yAxis;
        var points = overlay.points;
        if (coordinates.length > 0) {
            var currentPrecision_1 = ((_b = yAxis === null || yAxis === void 0 ? void 0 : yAxis.isInCandle()) !== null && _b !== void 0 ? _b : true) ? precision.price : precision.excludePriceVolumeMax;
            var lines_1 = [];
            var texts_1 = [];
            var startX_1 = 0;
            var endX_1 = bounding.width;
            if (coordinates.length > 1 && isNumber(points[0].value) && isNumber(points[1].value)) {
                var percents = [1, 0.786, 0.618, 0.5, 0.382, 0.236, 0];
                var yDif_1 = coordinates[0].y - coordinates[1].y;
                var valueDif_1 = points[0].value - points[1].value;
                percents.forEach(function (percent) {
                    var _a;
                    var y = coordinates[1].y + yDif_1 * percent;
                    var value = formatFoldDecimal(formatThousands((((_a = points[1].value) !== null && _a !== void 0 ? _a : 0) + valueDif_1 * percent).toFixed(currentPrecision_1), thousandsSeparator), decimalFoldThreshold);
                    lines_1.push({ coordinates: [{ x: startX_1, y: y }, { x: endX_1, y: y }] });
                    texts_1.push({
                        x: startX_1,
                        y: y,
                        text: "".concat(value, " (").concat((percent * 100).toFixed(1), "%)"),
                        baseline: 'bottom'
                    });
                });
            }
            return [
                {
                    type: 'line',
                    attrs: lines_1
                }, {
                    type: 'text',
                    isCheckEvent: false,
                    attrs: texts_1
                }
            ];
        }
        return [];
    }
};`,
    `var fibonacciLine = {
    name: 'fibonacciLine',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: function (_a) {
        var _b, _c, _d, _e, _f;
        var coordinates = _a.coordinates, bounding = _a.bounding, overlay = _a.overlay, precision = _a.precision, thousandsSeparator = _a.thousandsSeparator, decimalFoldThreshold = _a.decimalFoldThreshold, defaultStyles = _a.defaultStyles, yAxis = _a.yAxis;
        var points = overlay.points;
        if (coordinates.length > 0) {
            var currentPrecision_1 = ((_b = yAxis === null || yAxis === void 0 ? void 0 : yAxis.isInCandle()) !== null && _b !== void 0 ? _b : true) ? precision.price : precision.excludePriceVolumeMax;
            var lines_1 = [];
            var texts_1 = [];
            if (coordinates.length > 1 && isNumber(points[0].value) && isNumber(points[1].value)) {
                var rawStartX = Math.min(coordinates[0].x, coordinates[1].x);
                var rawEndX = Math.max(coordinates[0].x, coordinates[1].x);
                if (rawEndX - rawStartX < 12) {
                    var midX = (rawStartX + rawEndX) / 2;
                    rawStartX = midX - 6;
                    rawEndX = midX + 6;
                }
                if (rawEndX < -2 || rawStartX > bounding.width + 2) {
                    return [];
                }
                var startX_1 = Math.max(-2, rawStartX);
                var endX_1 = Math.min(bounding.width + 2, rawEndX);
                var labelX_1 = Math.max(4, Math.min(Math.max(4, bounding.width - 96), startX_1 + 2));
                var yDif_1 = coordinates[0].y - coordinates[1].y;
                var valueDif_1 = points[0].value - points[1].value;
                var percents = [0, 1, 0.618, 0.5, 0.382, 0.786, 0.236];
                var placedYs_1 = [];
                var minLabelGap_1 = 14;
                percents.forEach(function (percent) {
                    var _a;
                    var y = coordinates[1].y + yDif_1 * percent;
                    if (!Number.isFinite(y) || y < -2 || y > bounding.height + 2) {
                        return;
                    }
                    lines_1.push({ coordinates: [{ x: startX_1, y: y }, { x: endX_1, y: y }] });
                    if (y >= 12 && y <= bounding.height - 2) {
                        var collides = false;
                        for (var i = 0; i < placedYs_1.length; i++) {
                            if (Math.abs(placedYs_1[i] - y) < minLabelGap_1) {
                                collides = true;
                                break;
                            }
                        }
                        if (!collides) {
                            placedYs_1.push(y);
                            var value = formatFoldDecimal(formatThousands((((_a = points[1].value) !== null && _a !== void 0 ? _a : 0) + valueDif_1 * percent).toFixed(currentPrecision_1), thousandsSeparator), decimalFoldThreshold);
                            texts_1.push({
                                x: labelX_1,
                                y: y - 2,
                                text: "".concat(value, " (").concat((percent * 100).toFixed(1), "%)"),
                                baseline: 'bottom'
                            });
                        }
                    }
                });
            }
            var labelColor = ((_d = (_c = overlay.styles) === null || _c === void 0 ? void 0 : _c.line) === null || _d === void 0 ? void 0 : _d.color) || ((_f = (_e = defaultStyles) === null || _e === void 0 ? void 0 : _e.line) === null || _f === void 0 ? void 0 : _f.color) || '#2962ff';
            var result = [];
            if (lines_1.length > 0) {
                result.push({
                    type: 'line',
                    attrs: lines_1
                });
            }
            if (texts_1.length > 0) {
                result.push({
                    type: 'text',
                    ignoreEvent: true,
                    isCheckEvent: false,
                    attrs: texts_1,
                    styles: {
                        color: labelColor,
                        size: 11,
                        backgroundColor: 'transparent',
                        borderColor: 'transparent',
                        borderSize: 0,
                        paddingLeft: 3,
                        paddingRight: 3,
                        paddingTop: 1,
                        paddingBottom: 1
                    }
                });
            }
            return result;
        }
        return [];
    }
};`,
    'fibonacciLine (anchor span, contrast & collision skip)'
  );

  // 8b. Canvas: allow hardware-accelerated 2D canvas rendering (no getImageData calls exist).
  out = applyPatch(
    out,
    `        this._ctx = this._element.getContext('2d', { willReadFrequently: true });`,
    `        this._ctx = this._element.getContext('2d');`,
    'Canvas.getContext (GPU acceleration)'
  );

  // 9. Eliminate redundant DOM style writes and forced synchronous clientWidth/clientHeight reflows on every zoom/scroll frame.
  out = applyPatch(
    out,
    `    DrawWidget.prototype.updateImp = function (container, bounding, level) {
        var width = bounding.width, height = bounding.height, left = bounding.left;
        container.style.left = "".concat(left, "px");
        var l = level;
        var w = container.clientWidth;
        var h = container.clientHeight;
        if (width !== w || height !== h) {
            container.style.width = "".concat(width, "px");
            container.style.height = "".concat(height, "px");
            l = 3 /* UpdateLevel.Drawer */;
        }`,
    `    DrawWidget.prototype.updateImp = function (container, bounding, level) {
        var width = bounding.width, height = bounding.height, left = bounding.left;
        var nextLeft = "".concat(left, "px");
        if (container.style.left !== nextLeft) {
            container.style.left = nextLeft;
        }
        var l = level;
        if (this._lastDomWidth !== width || this._lastDomHeight !== height) {
            var nextW = "".concat(width, "px");
            var nextH = "".concat(height, "px");
            if (container.style.width !== nextW) {
                container.style.width = nextW;
            }
            if (container.style.height !== nextH) {
                container.style.height = nextH;
            }
            this._lastDomWidth = width;
            this._lastDomHeight = height;
            l = 3 /* UpdateLevel.Drawer */;
        }`,
    'DrawWidget.updateImp (zero-reflow style guard)'
  );

  out = applyPatch(
    out,
    `    Pane.prototype.update = function (level) {
        if (this._bounding.height !== this._container.clientHeight) {
            this._container.style.height = "".concat(this._bounding.height, "px");
        }
        this.updateImp(level !== null && level !== void 0 ? level : 3 /* UpdateLevel.Drawer */, this._container, this._bounding);
    };`,
    `    Pane.prototype.update = function (level) {
        var nextHeight = "".concat(this._bounding.height, "px");
        if (this._lastDomHeight !== this._bounding.height || this._container.style.height !== nextHeight) {
            this._container.style.height = nextHeight;
            this._lastDomHeight = this._bounding.height;
        }
        this.updateImp(level !== null && level !== void 0 ? level : 3 /* UpdateLevel.Drawer */, this._container, this._bounding);
    };`,
    'Pane.update (zero-reflow height guard)'
  );

  out = applyPatch(
    out,
    `    SeparatorWidget.prototype.updateImp = function (container, _bounding, level) {
        if (level === 4 /* UpdateLevel.All */ || level === 2 /* UpdateLevel.Separator */) {
            var styles = this.getPane().getChart().getStyles().separator;
            container.style.top = "".concat(-Math.floor((REAL_SEPARATOR_HEIGHT - styles.size) / 2), "px");
            container.style.height = "".concat(REAL_SEPARATOR_HEIGHT, "px");
        }
    };`,
    `    SeparatorWidget.prototype.updateImp = function (container, _bounding, level) {
        if (level === 4 /* UpdateLevel.All */ || level === 2 /* UpdateLevel.Separator */) {
            var styles = this.getPane().getChart().getStyles().separator;
            var nextTop = "".concat(-Math.floor((REAL_SEPARATOR_HEIGHT - styles.size) / 2), "px");
            var nextH = "".concat(REAL_SEPARATOR_HEIGHT, "px");
            if (container.style.top !== nextTop) {
                container.style.top = nextTop;
            }
            if (container.style.height !== nextH) {
                container.style.height = nextH;
            }
        }
    };`,
    'SeparatorWidget.updateImp (zero-mutation style guard)'
  );

  out = applyPatch(
    out,
    `    SeparatorPane.prototype.updateImp = function (level, container, bounding) {
        if (level === 4 /* UpdateLevel.All */ || level === 2 /* UpdateLevel.Separator */) {
            var styles = this.getChart().getStyles().separator;
            container.style.backgroundColor = styles.color;
            container.style.height = "".concat(bounding.height, "px");
            container.style.marginLeft = "".concat(bounding.left, "px");
            container.style.width = "".concat(bounding.width, "px");
            this._separatorWidget.update(level);
        }
    };`,
    `    SeparatorPane.prototype.updateImp = function (level, container, bounding) {
        if (level === 4 /* UpdateLevel.All */ || level === 2 /* UpdateLevel.Separator */) {
            var styles = this.getChart().getStyles().separator;
            var nextH = "".concat(bounding.height, "px");
            var nextLeft = "".concat(bounding.left, "px");
            var nextW = "".concat(bounding.width, "px");
            if (this._lastBg !== styles.color) {
                container.style.backgroundColor = styles.color;
                this._lastBg = styles.color;
            }
            if (container.style.height !== nextH) {
                container.style.height = nextH;
            }
            if (container.style.marginLeft !== nextLeft) {
                container.style.marginLeft = nextLeft;
            }
            if (container.style.width !== nextW) {
                container.style.width = nextW;
            }
            this._separatorWidget.update(level);
        }
    };`,
    'SeparatorPane.updateImp (zero-mutation style guard)'
  );

  // 13. O(1) incremental built-in VOL indicator calc on live updateData ticks & single-bar appends.
  out = applyPatch(
    out,
    `    calc: function (dataList, indicator) {
        var params = indicator.calcParams, figures = indicator.figures;
        var volSums = [];
        return dataList.map(function (kLineData, i) {
            var _a;
            var volume = (_a = kLineData.volume) !== null && _a !== void 0 ? _a : 0;
            var vol = { volume: volume };
            params.forEach(function (p, index) {
                var _a, _b;
                volSums[index] = ((_a = volSums[index]) !== null && _a !== void 0 ? _a : 0) + volume;
                if (i >= p - 1) {
                    vol[figures[index].key] = volSums[index] / p;
                    volSums[index] -= ((_b = dataList[i - (p - 1)].volume) !== null && _b !== void 0 ? _b : 0);
                }
            });
            return vol;
        });
    }`,
    `    calc: function (dataList, indicator) {
        var params = indicator.calcParams, figures = indicator.figures;
        var len = dataList.length;
        if (len === 0) {
            indicator._volCache = null;
            return [];
        }
        var pLen = params.length;
        var keys = new Array(pLen);
        for (var k = 0; k < pLen; k++) {
            keys[k] = figures[k] ? figures[k].key : "ma".concat(k + 1);
        }
        var paramsKey = params.join(',') + '|' + keys.join(',');
        var cache = indicator._volCache;
        var first = dataList[0];
        var firstVol = first && first.volume != null ? first.volume : 0;
        var canIncremental = false;
        if (cache && cache.paramsKey === paramsKey && cache.prefixLen >= 1 && (len === cache.prefixLen + 1 || len === cache.prefixLen + 2)) {
            var midIdx = cache.prefixLen >> 1;
            var mid = dataList[midIdx];
            var prev = dataList[cache.prefixLen - 1];
            var midVol = mid && mid.volume != null ? mid.volume : 0;
            var prevVol = prev && prev.volume != null ? prev.volume : 0;
            if (first && first.timestamp === cache.firstTs && firstVol === cache.firstVol &&
                mid && mid.timestamp === cache.midTs && midVol === cache.midVol &&
                prev && prev.timestamp === cache.prevTs && prevVol === cache.prevVol) {
                canIncremental = true;
            }
        }
        if (canIncremental) {
            var result = cache.result;
            var prefixSums = cache.prefixSums;
            if (len === cache.prefixLen + 2) {
                var penIdx = len - 2;
                var penBar = dataList[penIdx];
                var penVol = penBar && penBar.volume != null ? penBar.volume : 0;
                var penObj = { volume: penVol };
                for (var pi = 0; pi < pLen; pi++) {
                    var p = params[pi];
                    prefixSums[pi] = (prefixSums[pi] || 0) + penVol;
                    if (penIdx >= p - 1) {
                        penObj[keys[pi]] = prefixSums[pi] / p;
                        var dropBar = dataList[penIdx - (p - 1)];
                        prefixSums[pi] -= (dropBar && dropBar.volume != null ? dropBar.volume : 0);
                    }
                }
                result[penIdx] = penObj;
                cache.prefixLen = len - 1;
                var newMid = dataList[cache.prefixLen >> 1];
                cache.midTs = newMid ? newMid.timestamp : undefined;
                cache.midVol = newMid && newMid.volume != null ? newMid.volume : 0;
                cache.prevTs = penBar ? penBar.timestamp : undefined;
                cache.prevVol = penVol;
            }
            var lastIdx = len - 1;
            var lastBar = dataList[lastIdx];
            var lastVol = lastBar && lastBar.volume != null ? lastBar.volume : 0;
            var lastObj = { volume: lastVol };
            for (var li = 0; li < pLen; li++) {
                var lp = params[li];
                var sum = (prefixSums[li] || 0) + lastVol;
                if (lastIdx >= lp - 1) {
                    lastObj[keys[li]] = sum / lp;
                }
            }
            result[lastIdx] = lastObj;
            result.length = len;
            return result;
        }
        var volSums = new Array(pLen).fill(0);
        var prefixSumsCopy = null;
        var outList = new Array(len);
        for (var i = 0; i < len; i++) {
            var rowBar = dataList[i];
            var volVal = rowBar && rowBar.volume != null ? rowBar.volume : 0;
            var volObj = { volume: volVal };
            for (var j = 0; j < pLen; j++) {
                var period = params[j];
                volSums[j] += volVal;
                if (i >= period - 1) {
                    volObj[keys[j]] = volSums[j] / period;
                    var oldBar = dataList[i - (period - 1)];
                    volSums[j] -= (oldBar && oldBar.volume != null ? oldBar.volume : 0);
                }
            }
            outList[i] = volObj;
            if (i === len - 2) {
                prefixSumsCopy = volSums.slice();
            }
        }
        if (len >= 2 && prefixSumsCopy !== null) {
            var pLenNew = len - 1;
            var midBarNew = dataList[pLenNew >> 1];
            var prevBarNew = dataList[pLenNew - 1];
            indicator._volCache = {
                paramsKey: paramsKey,
                prefixLen: pLenNew,
                firstTs: first ? first.timestamp : undefined,
                firstVol: firstVol,
                midTs: midBarNew ? midBarNew.timestamp : undefined,
                midVol: midBarNew && midBarNew.volume != null ? midBarNew.volume : 0,
                prevTs: prevBarNew ? prevBarNew.timestamp : undefined,
                prevVol: prevBarNew && prevBarNew.volume != null ? prevBarNew.volume : 0,
                prefixSums: prefixSumsCopy,
                result: outList
            };
        }
        else {
            indicator._volCache = null;
        }
        return outList;
    }`,
    'VOL indicator calc (O(1) incremental)'
  );

  // 14. Cache container clientWidth in ChartImp._measurePaneWidth to eliminate forced synchronous
  // layout reflow on every 1s updateData tick, scroll, and wheel zoom frame.
  out = applyPatch(
    out,
    `    ChartImp.prototype._measurePaneWidth = function () {
        var _this = this;
        var totalWidth = Math.floor(this._container.clientWidth);`,
    `    ChartImp.prototype._measurePaneWidth = function () {
        var _this = this;
        if (!this._containerWidthObserver && typeof ResizeObserver === 'function' && this._container) {
            try {
                this._containerWidthObserver = new ResizeObserver(function () {
                    _this._cachedContainerWidth = null;
                });
                this._containerWidthObserver.observe(this._container);
            }
            catch (_e) {
                this._containerWidthObserver = null;
            }
        }
        if (!(this._cachedContainerWidth > 0)) {
            this._cachedContainerWidth = Math.floor(this._container.clientWidth);
        }
        var totalWidth = this._cachedContainerWidth;`,
    'ChartImp._measurePaneWidth (cached clientWidth)'
  );

  out = applyPatch(
    out,
    `        this._chartStore.getTimeScaleStore().setTotalBarSpace(mainWidth);
        var paneBounding = { width: totalWidth };
        var mainBounding = { width: mainWidth, left: mainLeft };
        var yAxisBounding = { width: yAxisWidth, left: yAxisLeft };
        var separatorFill = styles.separator.fill;
        var separatorBounding;
        if (isOutside && !separatorFill) {
            separatorBounding = mainBounding;
        }
        else {
            separatorBounding = paneBounding;
        }
        this._drawPanes.forEach(function (pane) {
            var _a;
            (_a = _this._separatorPanes.get(pane)) === null || _a === void 0 ? void 0 : _a.setBounding(separatorBounding);
            pane.setBounding(paneBounding, mainBounding, yAxisBounding);
        });`,
    `        var separatorFill = styles.separator.fill;
        var widthKey = totalWidth + '|' + mainWidth + '|' + yAxisWidth + '|' + mainLeft + '|' + yAxisLeft + '|' + (separatorFill ? 1 : 0) + '|' + this._drawPanes.length;
        if (this._lastPaneWidthKey === widthKey) {
            return;
        }
        this._lastPaneWidthKey = widthKey;
        this._chartStore.getTimeScaleStore().setTotalBarSpace(mainWidth);
        var paneBounding = { width: totalWidth };
        var mainBounding = { width: mainWidth, left: mainLeft };
        var yAxisBounding = { width: yAxisWidth, left: yAxisLeft };
        var separatorBounding;
        if (isOutside && !separatorFill) {
            separatorBounding = mainBounding;
        }
        else {
            separatorBounding = paneBounding;
        }
        this._drawPanes.forEach(function (pane) {
            var _a;
            (_a = _this._separatorPanes.get(pane)) === null || _a === void 0 ? void 0 : _a.setBounding(separatorBounding);
            pane.setBounding(paneBounding, mainBounding, yAxisBounding);
        });`,
    'ChartImp._measurePaneWidth (skip unchanged bounding)'
  );

  out = applyPatch(
    out,
    `    ChartImp.prototype.adjustPaneViewport = function (shouldMeasureHeight, shouldMeasureWidth, shouldUpdate, shouldAdjustYAxis, shouldForceAdjustYAxis) {
        if (shouldMeasureHeight) {
            this._measurePaneHeight();
        }`,
    `    ChartImp.prototype.adjustPaneViewport = function (shouldMeasureHeight, shouldMeasureWidth, shouldUpdate, shouldAdjustYAxis, shouldForceAdjustYAxis) {
        if (shouldMeasureHeight) {
            this._cachedContainerWidth = null;
            this._lastPaneWidthKey = '';
            this._measurePaneHeight();
        }`,
    'ChartImp.adjustPaneViewport (invalidate width cache on height measure)'
  );

  out = applyPatch(
    out,
    `    ChartImp.prototype.resize = function () {
        this.adjustPaneViewport(true, true, true, true, true);
    };
    ChartImp.prototype.destroy = function () {
        this._chartEvent.destroy();`,
    `    ChartImp.prototype.resize = function () {
        this._cachedContainerWidth = null;
        this._lastPaneWidthKey = '';
        this.adjustPaneViewport(true, true, true, true, true);
    };
    ChartImp.prototype.destroy = function () {
        if (this._containerWidthObserver) {
            this._containerWidthObserver.disconnect();
            this._containerWidthObserver = null;
        }
        this._cachedContainerWidth = null;
        this._lastPaneWidthKey = '';
        this._chartEvent.destroy();`,
    'ChartImp.resize/destroy (width cache lifecycle)'
  );

  return out;
}
