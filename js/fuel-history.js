const HISTORY_URL = './data/fuel-price-history.json';
export const HISTORY_STORAGE_KEY = 'mytools_fuelhistory_v1';

const DAY_MS = 24 * 60 * 60 * 1000;
const SVG_NS = 'http://www.w3.org/2000/svg';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CHART_WIDTH = 640;
const CHART_HEIGHT = 280;
const CHART_PADDING = { left: 68, right: 16, top: 28, bottom: 44 };
const MOBILE_CHART_PADDING = { left: 52, right: 8, top: 18, bottom: 38 };

export function getResponsiveChartOptions(containerWidth) {
  if (Number.isFinite(containerWidth) && containerWidth <= 0) return null;
  const width = Number.isFinite(containerWidth) ? Math.round(containerWidth) : CHART_WIDTH;
  if (width <= 0) return null;
  const compact = width < 420;
  return {
    width,
    height: width * CHART_HEIGHT / CHART_WIDTH,
    padding: compact ? MOBILE_CHART_PADDING : CHART_PADDING,
    xTickCount: compact ? 2 : 3,
    yTickCount: compact ? 3 : 5,
  };
}

export function loadSelection(savedValue) {
  const fallback = { preset: 'week', from: '', to: '' };
  try {
    const saved = JSON.parse(savedValue);
    return {
      preset: 'week',
      from: typeof saved?.from === 'string' ? saved.from : '',
      to: typeof saved?.to === 'string' ? saved.to : '',
    };
  } catch (_) {
    return fallback;
  }
}

export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function dayNumber(value) {
  return isValidIsoDate(value)
    ? Math.trunc(Date.parse(`${value}T00:00:00.000Z`) / DAY_MS)
    : null;
}

export function addCalendarDays(value, amount) {
  const ordinal = dayNumber(value);
  if (ordinal === null || !Number.isInteger(amount)) return null;
  return new Date((ordinal + amount) * DAY_MS).toISOString().slice(0, 10);
}

export function differenceInCalendarDays(from, to) {
  const fromDay = dayNumber(from);
  const toDay = dayNumber(to);
  return fromDay === null || toDay === null ? null : toDay - fromDay;
}

export function getStockholmDate(instant = new Date()) {
  const date = instant instanceof Date ? instant : new Date(instant);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Stockholm',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function validateCustomRange(from, to) {
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) {
    return { valid: false, error: 'Choose a valid start and end date.' };
  }
  if (from > to) {
    return { valid: false, error: 'The start date must be on or before the end date.' };
  }
  return { valid: true, error: '' };
}

export function resolveDateRange(selection, referenceDate = new Date()) {
  const options = typeof selection === 'string' ? { preset: selection } : (selection ?? {});
  const preset = options.preset;

  if (preset === 'all') return { from: null, to: null };
  if (preset === 'custom') {
    return validateCustomRange(options.from, options.to).valid
      ? { from: options.from, to: options.to }
      : null;
  }

  const todayValue = options.today ?? referenceDate;
  const today = typeof todayValue === 'string' ? todayValue : getStockholmDate(todayValue);
  if (!isValidIsoDate(today)) return null;

  const days = preset === 'week' ? 7 : preset === 'month' ? 30 : null;
  if (days === null) return null;
  return { from: addCalendarDays(today, 1 - days), to: today };
}

export function normalizeHistory(history) {
  if (!Array.isArray(history)) return [];
  const byDate = new Map();
  for (const entry of history) {
    if (!entry || !isValidIsoDate(entry.date)
      || typeof entry.median !== 'number' || !Number.isFinite(entry.median)) continue;
    byDate.set(entry.date, { ...entry });
  }
  return [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
}

export function filterHistoryByRange(history, selection, referenceDate = new Date()) {
  const range = resolveDateRange(selection, referenceDate);
  if (!range) return [];
  return normalizeHistory(history).filter(entry =>
    (range.from === null || entry.date >= range.from)
    && (range.to === null || entry.date <= range.to));
}

export function splitContiguousSegments(points) {
  const sorted = normalizeHistory(points);
  const segments = [];
  let segment = [];

  for (const point of sorted) {
    const previous = segment[segment.length - 1];
    if (previous && differenceInCalendarDays(previous.date, point.date) !== 1) {
      segments.push(segment);
      segment = [];
    }
    segment.push(point);
  }
  if (segment.length) segments.push(segment);
  return segments;
}

export function findNearestPointIndex(points, x) {
  if (!Array.isArray(points) || !Number.isFinite(x)) return -1;

  let nearestIndex = -1;
  let nearestDistance = Infinity;
  for (let index = 0; index < points.length; index += 1) {
    const pointX = points[index]?.x;
    if (!Number.isFinite(pointX)) continue;
    const distance = Math.abs(pointX - x);
    if (distance < nearestDistance) {
      nearestIndex = index;
      nearestDistance = distance;
    }
  }
  return nearestIndex;
}

export function stepSelectionIndex(currentIndex, key, pointCount) {
  if (!Number.isInteger(pointCount) || pointCount < 1) return null;
  const index = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < pointCount
    ? currentIndex : pointCount - 1;

  switch (key) {
    case 'ArrowLeft': return Math.max(0, index - 1);
    case 'ArrowRight': return Math.min(pointCount - 1, index + 1);
    case 'Home': return 0;
    case 'End': return pointCount - 1;
    default: return null;
  }
}

function ordinalToDate(ordinal) {
  return new Date(ordinal * DAY_MS).toISOString().slice(0, 10);
}

export function scalePricePoints(history, options = {}) {
  const width = Number.isFinite(options.width) && options.width > 0
    ? options.width : CHART_WIDTH;
  const height = Number.isFinite(options.height) && options.height > 0
    ? options.height : CHART_HEIGHT;
  const requestedPadding = options.padding && typeof options.padding === 'object'
    ? options.padding : {};
  const padding = Object.fromEntries(Object.entries(CHART_PADDING).map(([key, fallback]) => [
    key,
    Number.isFinite(requestedPadding[key]) && requestedPadding[key] >= 0
      ? requestedPadding[key] : fallback,
  ]));
  const xTickCount = Number.isInteger(options.xTickCount) && options.xTickCount >= 2
    ? options.xTickCount : 3;
  const yTickCount = Number.isInteger(options.yTickCount) && options.yTickCount >= 2
    ? options.yTickCount : 5;
  const plot = {
    left: padding.left,
    right: width - padding.right,
    top: padding.top,
    bottom: height - padding.bottom,
  };
  plot.width = plot.right - plot.left;
  plot.height = plot.bottom - plot.top;
  if (plot.width <= 0 || plot.height <= 0) {
    throw new RangeError('Chart dimensions must leave a positive plot area.');
  }

  const entries = normalizeHistory(history);
  if (!entries.length) return { width, height, plot, points: [], xTicks: [], yTicks: [] };

  const firstDay = dayNumber(entries[0].date);
  const lastDay = dayNumber(entries[entries.length - 1].date);
  const xForDate = date => firstDay === lastDay
    ? plot.left + plot.width / 2
    : plot.left + ((dayNumber(date) - firstDay) / (lastDay - firstDay)) * plot.width;

  const prices = entries.map(entry => entry.median);
  const rawMin = Math.min(...prices);
  const rawMax = Math.max(...prices);
  const spread = rawMax - rawMin;
  const pricePadding = Math.max(spread * 0.1, spread === 0 ? 0.25 : 0.05);
  const minPrice = rawMin - pricePadding;
  const maxPrice = rawMax + pricePadding;
  const yForPrice = price => plot.bottom
    - ((price - minPrice) / (maxPrice - minPrice)) * plot.height;

  const points = entries.map(entry => ({
    ...entry,
    x: xForDate(entry.date),
    y: yForPrice(entry.median),
  }));
  const tickDays = [...new Set(Array.from({ length: xTickCount }, (_, index) =>
    Math.round(firstDay + ((lastDay - firstDay) * index) / (xTickCount - 1))))];
  const xTicks = tickDays.map(ordinal => {
    const date = ordinalToDate(ordinal);
    return { date, x: xForDate(date) };
  });
  const yTicks = Array.from({ length: yTickCount }, (_, index) => {
    const value = minPrice + ((maxPrice - minPrice) * index) / (yTickCount - 1);
    return { value, y: yForPrice(value) };
  });

  return {
    width,
    height,
    plot,
    points,
    xTicks,
    yTicks,
    yDomain: { min: minPrice, max: maxPrice },
  };
}

function formatPrice(value) {
  return value.toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatReadoutPrice(value) {
  return Number.isFinite(value) ? `${value.toFixed(2)} kr/l` : 'unavailable';
}

function formatPointReadout(point) {
  const range = Number.isFinite(point.cheapest) && Number.isFinite(point.mostExpensive)
    ? `${point.cheapest.toFixed(2)}–${point.mostExpensive.toFixed(2)} kr/l`
    : 'unavailable';
  return `${point.date} · Median ${formatReadoutPrice(point.median)} · `
    + `Cheapest–most expensive ${range}.`;
}

function formatDateLabel(value) {
  return new Intl.DateTimeFormat('sv-SE', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00.000Z`));
}

function svgElement(name, attributes = {}, text = null) {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  if (text !== null) element.textContent = text;
  return element;
}

function updateCrosshair(chart, index, visible) {
  if (!chart) return;
  const point = chart.layout.points[index];
  const visibility = visible && point ? 'visible' : 'hidden';
  chart.crosshairLine.setAttribute('visibility', visibility);
  chart.crosshairDot.setAttribute('visibility', visibility);
  if (visibility === 'hidden') return;

  chart.crosshairLine.setAttribute('x1', point.x);
  chart.crosshairLine.setAttribute('x2', point.x);
  chart.crosshairDot.setAttribute('cx', point.x);
  chart.crosshairDot.setAttribute('cy', point.y);
}

function renderChart(chartHost, entries, chartOptions) {
  const layout = scalePricePoints(entries, chartOptions);
  const prices = layout.points.map(point => point.median);
  const first = layout.points[0];
  const last = layout.points[layout.points.length - 1];
  const summary = `Fuel price history, median in SEK per litre, from ${formatPrice(Math.min(...prices))} `
    + `to ${formatPrice(Math.max(...prices))}, ${layout.points.length} daily observations `
    + `from ${first.date} through ${last.date}.`;
  const svg = svgElement('svg', {
    viewBox: `0 0 ${layout.width} ${layout.height}`,
    role: 'img',
    'aria-label': summary,
    class: 'fuel-history-chart',
    preserveAspectRatio: 'xMidYMid meet',
    focusable: 'false',
  });
  svg.append(svgElement('title', {}, summary));

  for (const tick of layout.yTicks) {
    svg.append(svgElement('line', {
      x1: layout.plot.left,
      x2: layout.plot.right,
      y1: tick.y,
      y2: tick.y,
      class: 'fuel-history-gridline',
    }));
    svg.append(svgElement('text', {
      x: layout.plot.left - 8,
      y: tick.y + 4,
      class: 'fuel-history-axis-text',
      'text-anchor': 'end',
    }, formatPrice(tick.value)));
  }

  svg.append(svgElement('text', {
    x: layout.plot.left,
    y: 16,
    class: 'fuel-history-axis-title',
  }, 'SEK/l'));

  for (const tick of layout.xTicks) {
    const anchor = tick.x <= layout.plot.left + 1
      ? 'start' : tick.x >= layout.plot.right - 1 ? 'end' : 'middle';
    svg.append(svgElement('text', {
      x: tick.x,
      y: layout.plot.bottom + 20,
      class: 'fuel-history-axis-text',
      'text-anchor': anchor,
    }, formatDateLabel(tick.date)));
  }
  svg.append(svgElement('text', {
    x: (layout.plot.left + layout.plot.right) / 2,
    y: layout.height - 4,
    class: 'fuel-history-axis-title',
    'text-anchor': 'middle',
  }, 'Date'));

  for (const segment of splitContiguousSegments(layout.points)) {
    if (segment.length < 2) continue;
    const path = segment.map((point, index) =>
      `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ');
    svg.append(svgElement('path', { d: path, class: 'fuel-history-line' }));
  }

  for (const point of layout.points) {
    const circle = svgElement('circle', {
      cx: point.x,
      cy: point.y,
      r: layout.points.length > 50 ? 1.75 : 3.5,
      class: 'fuel-history-point',
    });
    circle.append(svgElement('title', {},
      `${point.date}: ${formatPrice(point.median)} SEK/l median`));
    svg.append(circle);
  }

  const crosshairLine = svgElement('line', {
    x1: first.x,
    x2: first.x,
    y1: layout.plot.top,
    y2: layout.plot.bottom,
    class: 'fuel-history-crosshair-line',
    visibility: 'hidden',
  });
  const crosshairDot = svgElement('circle', {
    cx: first.x,
    cy: first.y,
    r: 4,
    class: 'fuel-history-crosshair-dot',
    visibility: 'hidden',
  });
  svg.append(crosshairLine, crosshairDot);

  chartHost.replaceChildren(svg);
  return { layout, svg, crosshairLine, crosshairDot };
}

function readSavedSelection() {
  try {
    return loadSelection(globalThis.localStorage.getItem(HISTORY_STORAGE_KEY));
  } catch (_) {
    return loadSelection(null);
  }
}

function saveSelection(selection) {
  try {
    globalThis.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(selection));
  } catch (_) {
    // The chart remains usable when browser storage is disabled.
  }
}

export function initFuelHistory(doc = globalThis.document) {
  if (!doc) return;
  const card = doc.getElementById('fuel-history-card');
  if (!card || card.dataset.fuelHistoryReady === 'true') return;

  const rangeButtons = [...card.querySelectorAll('[data-history-range]')];
  const customPanel = card.querySelector('#fuel-history-custom');
  const fromInput = card.querySelector('#fuel-history-from');
  const toInput = card.querySelector('#fuel-history-to');
  const applyButton = card.querySelector('#fuel-history-apply');
  const message = card.querySelector('#fuel-history-message');
  const loading = card.querySelector('#fuel-history-loading');
  const chartHost = card.querySelector('#fuel-history-chart');
  const readout = card.querySelector('#fuel-history-readout');
  const retryButton = card.querySelector('#fuel-history-retry');
  if (!message || !loading || !chartHost || !readout) return;

  card.dataset.fuelHistoryReady = 'true';
  const state = {
    selection: readSavedSelection(),
    history: [],
    loaded: false,
    failed: false,
    renderedWidth: null,
    selectedDate: null,
    crosshairVisible: true,
    chart: null,
    activePointerId: null,
    lastPointerType: null,
  };
  fromInput.value = state.selection.from;
  toInput.value = state.selection.to;

  const selectPoint = (index, visible = true) => {
    const point = state.chart?.layout.points[index];
    if (!point) return;
    state.selectedDate = point.date;
    state.crosshairVisible = visible;
    updateCrosshair(state.chart, index, visible);
    readout.textContent = formatPointReadout(point);
  };

  const hideCrosshair = () => {
    state.crosshairVisible = false;
    updateCrosshair(state.chart, -1, false);
  };

  const updateControls = () => {
    for (const button of rangeButtons) {
      button.setAttribute('aria-pressed',
        String(button.dataset.historyRange === state.selection.preset));
    }
    if (customPanel) customPanel.hidden = state.selection.preset !== 'custom';
  };

  const renderSelection = () => {
    if (!state.loaded || state.failed) return;
    if (state.selection.preset === 'custom') {
      const validation = validateCustomRange(state.selection.from, state.selection.to);
      if (!validation.valid) {
        state.chart = null;
        chartHost.replaceChildren();
        readout.textContent = '';
        message.textContent = validation.error;
        return;
      }
    }
    if (!state.history.length) {
      state.chart = null;
      state.selectedDate = null;
      state.crosshairVisible = true;
      chartHost.replaceChildren();
      readout.textContent = '';
      message.textContent = 'No valid fuel-price history is available yet.';
      return;
    }

    const points = filterHistoryByRange(state.history, state.selection);
    if (!points.length) {
      state.chart = null;
      state.selectedDate = null;
      state.crosshairVisible = true;
      chartHost.replaceChildren();
      readout.textContent = '';
      message.textContent = 'No prices are recorded in this date range. Try a wider range.';
      return;
    }
    message.textContent = `Showing ${points.length} daily observations · `
      + `${points[0].date} – ${points[points.length - 1].date}.`;
    const chartOptions = getResponsiveChartOptions(chartHost.getBoundingClientRect().width);
    if (!chartOptions) {
      state.renderedWidth = null;
      state.chart = null;
      chartHost.replaceChildren();
      readout.textContent = '';
      return;
    }
    state.renderedWidth = chartOptions.width;
    let selectedIndex = points.findIndex(point => point.date === state.selectedDate);
    if (selectedIndex < 0) {
      selectedIndex = points.length - 1;
      state.selectedDate = points[selectedIndex].date;
      state.crosshairVisible = true;
    }
    state.chart = renderChart(chartHost, points, chartOptions);
    selectPoint(selectedIndex, state.crosshairVisible);
  };

  const selectNearestPoint = event => {
    const chart = state.chart;
    const bounds = chart?.svg.getBoundingClientRect();
    if (!chart || !bounds?.width) return;
    const pointerX = ((event.clientX - bounds.left) / bounds.width) * chart.layout.width;
    const index = findNearestPointIndex(chart.layout.points, pointerX);
    if (index >= 0) selectPoint(index);
  };

  chartHost.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse' || event.pointerType === 'pen'
      || (event.pointerType === 'touch' && event.pointerId === state.activePointerId)) {
      state.lastPointerType = event.pointerType;
      selectNearestPoint(event);
    }
  });
  chartHost.addEventListener('pointerdown', event => {
    state.lastPointerType = event.pointerType;
    if (event.pointerType === 'touch') {
      state.activePointerId = event.pointerId;
      try {
        chartHost.setPointerCapture(event.pointerId);
      } catch (_) {
        // Synthetic pointer events may not have an active browser pointer.
      }
    }
    selectNearestPoint(event);
  });
  const finishPointer = event => {
    if (state.activePointerId === event.pointerId) state.activePointerId = null;
    state.lastPointerType = event.pointerType || state.lastPointerType;
  };
  chartHost.addEventListener('pointerup', finishPointer);
  chartHost.addEventListener('pointercancel', finishPointer);
  chartHost.addEventListener('pointerleave', event => {
    const pointerType = event.pointerType || state.lastPointerType;
    if (pointerType !== 'touch') hideCrosshair();
  });
  chartHost.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      hideCrosshair();
      return;
    }
    const points = state.chart?.layout.points ?? [];
    const currentIndex = points.findIndex(point => point.date === state.selectedDate);
    const nextIndex = stepSelectionIndex(currentIndex, event.key, points.length);
    if (nextIndex === null) return;
    event.preventDefault();
    selectPoint(nextIndex);
  });

  const choosePreset = preset => {
    if (preset === 'custom') {
      state.selection = {
        preset,
        from: fromInput.value || (state.selection.preset === 'custom' ? state.selection.from : ''),
        to: toInput.value || (state.selection.preset === 'custom' ? state.selection.to : ''),
      };
    } else {
      state.selection = { preset, from: '', to: '' };
    }
    updateControls();
    saveSelection(state.selection);
    renderSelection();
  };

  for (const button of rangeButtons) {
    button.addEventListener('click', () => choosePreset(button.dataset.historyRange));
  }
  applyButton?.addEventListener('click', () => {
    state.selection = { preset: 'custom', from: fromInput.value, to: toInput.value };
    updateControls();
    saveSelection(state.selection);
    renderSelection();
  });

  retryButton?.addEventListener('click', loadHistory);
  updateControls();

  let resizeObserver = null;
  let resizeTimer = null;
  let resizeDisposed = false;
  const view = doc.defaultView ?? globalThis.window;

  function disposeResizeObserver() {
    if (resizeDisposed) return;
    resizeDisposed = true;
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = null;
    view?.removeEventListener('resize', scheduleChartResize);
    view?.removeEventListener('pagehide', disposeResizeObserver);
  }

  function scheduleChartResize() {
    if (resizeDisposed) return;
    if (chartHost.isConnected === false) {
      disposeResizeObserver();
      return;
    }
    const chartOptions = getResponsiveChartOptions(chartHost.getBoundingClientRect().width);
    if (!chartOptions) {
      state.renderedWidth = null;
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      resizeTimer = null;
      return;
    }
    if (chartOptions.width === state.renderedWidth) return;
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      if (resizeDisposed) return;
      if (chartHost.isConnected === false) {
        disposeResizeObserver();
        return;
      }
      if (!state.loaded || state.failed) return;
      const currentOptions = getResponsiveChartOptions(
        chartHost.getBoundingClientRect().width,
      );
      if (!currentOptions) {
        state.renderedWidth = null;
        return;
      }
      if (currentOptions.width !== state.renderedWidth) renderSelection();
    }, 100);
  }

  const ResizeObserverCtor = view?.ResizeObserver ?? globalThis.ResizeObserver;
  if (typeof ResizeObserverCtor === 'function') {
    resizeObserver = new ResizeObserverCtor(scheduleChartResize);
    resizeObserver.observe(chartHost);
  } else {
    view?.addEventListener('resize', scheduleChartResize, { passive: true });
  }
  view?.addEventListener('pagehide', disposeResizeObserver, { once: true });

  async function loadHistory() {
    state.loaded = false;
    state.failed = false;
    if (retryButton) retryButton.hidden = true;
    message.textContent = 'Loading fuel price history…';
    loading.hidden = false;
    const pulseTimer = setTimeout(() => loading.classList.add('is-loading'), 200);
    try {
      const response = await fetch(HISTORY_URL, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!Array.isArray(payload)) throw new Error('Expected a history array');
      state.history = normalizeHistory(payload);
      state.loaded = true;
    } catch (_) {
      state.failed = true;
      message.textContent = 'Fuel price history could not be loaded. Check your connection and try again.';
      if (retryButton) retryButton.hidden = false;
    } finally {
      clearTimeout(pulseTimer);
      loading.hidden = true;
      loading.classList.remove('is-loading');
    }
    renderSelection();
  }

  loadHistory();
}

if (typeof document !== 'undefined') {
  const start = () => initFuelHistory(document);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
