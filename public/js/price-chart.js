/* Map asset price chart, shared by the dashboard's Price History and the asset
   page. The server builds the points (utils/priceSeries.js): one per day, week or
   month, with gifts, dumps and one-off trades already left out.
   - Median view (default): the typical price per period, the middle half of
     sales (25th to 75th percentile) as dashed lines, sales count underneath.
   - Candles view: open, high, low and close, sales count underneath.
   Both add the median's moving average (about a month: 7 days, 4 weeks or
   3 months) and how many were listed for sale, on the left axis. Click a
   legend item to hide that line (Fyscher, 2026-12-08); the caller remembers
   which are hidden across redraws (a different period, interval or view). */
const PriceChart = (() => {
  const DAY_MS = 86_400_000;
  const INTERVALS = {
    day: { name: 'Daily', unit: 'day', average: '7-day average' },
    week: { name: 'Weekly (Monday to Sunday, UTC)', unit: 'week', average: '4-week average' },
    month: { name: 'Monthly', unit: 'month', average: '3-month average' },
  };
  const COLORS = { median: '#a78bfa', candle: '#10b981', average: '#38bdf8', band: 'rgba(148, 163, 184, 0.55)', listed: '#f59e0b', volume: 'rgba(124, 58, 237, 0.35)' };

  /** The first day of the day's, week's or month's bucket (matches the server's bucketOf). */
  function bucketOf(day, interval) {
    if (interval === 'week') {
      const d = new Date(`${day}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      return d.toISOString().slice(0, 10);
    }
    if (interval === 'month') return `${day.slice(0, 7)}-01`;
    return day;
  }

  /** The points from the last `days` days (0 = all), in whole periods. */
  function within(points, interval, days) {
    if (!days) return points;
    const from = bucketOf(new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10), interval);
    return points.filter(p => p.time >= from);
  }

  /** "12 weeks", "1 month", ... */
  function count(n, interval) {
    return `${n} ${INTERVALS[interval].unit}${n === 1 ? '' : 's'}`;
  }

  /** What the chart shows, for the note under it (the legend names the lines). */
  function describe(view, interval) {
    const { name, average } = INTERVALS[interval];
    return view === 'candles'
      ? `${name} open, high, low and close of what sellers received, with the median's ${average}.`
      : `${name} median of what sellers received, its ${average}, and the middle half of sales between the dashed lines.`;
  }

  /** The legend's items for this view: each names a key in the series map draw() builds. */
  function legendItems(view, interval, hasListed) {
    const lineSwatch = (color, dashed) => `<span style="display:inline-block;width:18px;border-top:2px ${dashed ? 'dashed' : 'solid'} ${color}"></span>`;
    return [
      { key: 'price', label: view === 'candles' ? 'Candles' : 'Median', swatch: lineSwatch(view === 'candles' ? COLORS.candle : COLORS.median) },
      { key: 'average', label: INTERVALS[interval].average, swatch: lineSwatch(COLORS.average) },
      view === 'candles' ? null : { key: 'band', label: 'Middle half', swatch: lineSwatch(COLORS.band, true) },
      hasListed ? { key: 'listed', label: 'Listed for sale (left axis)', swatch: lineSwatch(COLORS.listed) } : null,
      { key: 'volume', label: 'Sales', swatch: `<span style="display:inline-block;width:10px;height:10px;background:${COLORS.volume}"></span>` },
    ].filter(Boolean);
  }

  /**
   * The legend bar: a button per item, dimmed when `hidden` has its key. A click
   * toggles the key in `hidden` and calls `onToggle(key, nowHidden)`.
   */
  function legend(items, hidden, onToggle) {
    const el = document.createElement('div');
    el.className = 'price-chart-legend';
    el.style.cssText = 'display:flex;flex-wrap:wrap;gap:0.4rem 1rem;font-size:0.72rem;color:#94a3b8;margin-bottom:0.4rem';
    const opacity = key => (hidden.has(key) ? '0.35' : '1');
    el.innerHTML = items.map(it => `
      <button type="button" data-legend-key="${it.key}" title="Click to ${hidden.has(it.key) ? 'show' : 'hide'}"
        style="display:inline-flex;align-items:center;gap:0.35rem;background:none;border:none;padding:0;margin:0;font:inherit;color:inherit;cursor:pointer;opacity:${opacity(it.key)}">
        ${it.swatch}<span>${it.label}</span>
      </button>`).join('');
    el.addEventListener('click', e => {
      const btn = e.target.closest('[data-legend-key]');
      if (!btn) return;
      const key = btn.dataset.legendKey;
      const nowHidden = !hidden.has(key);
      if (nowHidden) hidden.add(key); else hidden.delete(key);
      btn.style.opacity = opacity(key);
      btn.title = `Click to ${nowHidden ? 'show' : 'hide'}`;
      onToggle(key, nowHidden);
    });
    return el;
  }

  /**
   * Draw `points` into `el`, with `listed` ({ time, listed }) on the left axis
   * when given. `hidden` (a Set of legend keys) starts those lines hidden; pass
   * the same Set back in on the next draw to keep what the user turned off.
   * Returns a handle whose remove() tears it down.
   */
  function draw(el, points, { view = 'median', interval = 'week', listed = [], height = 320, background = 'transparent', hidden = new Set() } = {}) {
    const hasListed = listed.length > 0;
    const chart = LightweightCharts.createChart(el, {
      width: el.clientWidth,
      height,
      layout: { background: { color: background }, textColor: '#94a3b8' },
      grid: { vertLines: { color: '#1c1c30' }, horzLines: { color: '#1c1c30' } },
      rightPriceScale: { borderColor: '#1c1c30', scaleMargins: { top: 0.08, bottom: 0.24 } },
      leftPriceScale: { visible: hasListed, borderColor: '#1c1c30', scaleMargins: { top: 0.08, bottom: 0 } },
      timeScale: { borderColor: '#1c1c30', timeVisible: false },
      crosshair: { mode: 1 },
    });
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    const visible = key => !hidden.has(key);
    const seriesByKey = {};

    if (view === 'candles') {
      const candles = chart.addCandlestickSeries({
        upColor: '#10b981', downColor: '#ef4444', borderVisible: false, wickUpColor: '#10b981', wickDownColor: '#ef4444',
        visible: visible('price'),
      });
      candles.setData(points.map(p => ({ time: p.time, open: p.open, high: p.high, low: p.low, close: p.close })));
      seriesByKey.price = [candles];
    } else {
      const band = { ...quiet, color: COLORS.band, lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, visible: visible('band') };
      const p75 = chart.addLineSeries(band); p75.setData(points.map(p => ({ time: p.time, value: p.p75 })));
      const p25 = chart.addLineSeries(band); p25.setData(points.map(p => ({ time: p.time, value: p.p25 })));
      const median = chart.addLineSeries({ color: COLORS.median, lineWidth: 2, priceLineVisible: false, visible: visible('price') });
      median.setData(points.map(p => ({ time: p.time, value: p.median })));
      seriesByKey.band = [p75, p25];
      seriesByKey.price = [median];
    }
    const average = chart.addLineSeries({ ...quiet, color: COLORS.average, lineWidth: 2, visible: visible('average') });
    average.setData(points.filter(p => p.avg != null).map(p => ({ time: p.time, value: p.avg })));
    seriesByKey.average = [average];
    if (hasListed) {
      // A count never goes below zero: start the left axis there.
      const fromZero = range => (range ? { ...range, priceRange: { ...range.priceRange, minValue: 0 } } : range);
      const listedSeries = chart.addLineSeries({
        color: COLORS.listed, lineWidth: 1, priceScaleId: 'left', priceLineVisible: false, priceFormat: { type: 'volume' },
        autoscaleInfoProvider: original => fromZero(original()), visible: visible('listed'),
      });
      listedSeries.setData(listed.map(p => ({ time: p.time, value: p.listed })));
      seriesByKey.listed = [listedSeries];
    }
    const volume = chart.addHistogramSeries({ ...quiet, priceScaleId: 'vol', color: COLORS.volume, priceFormat: { type: 'volume' }, visible: visible('volume') });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    volume.setData(points.map(p => ({ time: p.time, value: p.volume })));
    seriesByKey.volume = [volume];
    chart.timeScale().fitContent();

    const key = legend(legendItems(view, interval, hasListed), hidden, (k, nowHidden) => {
      for (const s of seriesByKey[k] || []) s.applyOptions({ visible: !nowHidden });
    });
    el.before(key);

    const obs = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    obs.observe(el);
    return { remove() { obs.disconnect(); chart.remove(); key.remove(); } };
  }

  return { bucketOf, within, count, describe, draw };
})();
