import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addCalendarDays,
  differenceInCalendarDays,
  filterHistoryByRange,
  getResponsiveChartOptions,
  getStockholmDate,
  loadSelection,
  resolveDateRange,
  scalePricePoints,
  splitContiguousSegments,
  validateCustomRange,
} from '../js/fuel-history.js';

const history = [
  { date: '2026-03-23', median: 16.1 },
  { date: '2026-03-24', median: 16.2 },
  { date: '2026-03-30', median: 16.8 },
  { date: '2026-04-01', median: 17.0 },
];

test('calendar date math follows Stockholm days across the spring DST boundary', () => {
  assert.equal(getStockholmDate(new Date('2026-03-29T23:30:00Z')), '2026-03-30');
  assert.equal(addCalendarDays('2026-03-30', -6), '2026-03-24');
  assert.equal(differenceInCalendarDays('2026-03-28', '2026-03-30'), 2);
  assert.deepEqual(resolveDateRange({ preset: 'week', today: '2026-03-30' }), {
    from: '2026-03-24',
    to: '2026-03-30',
  });
});

test('week, month, and all presets filter inclusively', () => {
  assert.deepEqual(
    filterHistoryByRange(history, { preset: 'week', today: '2026-03-30' }).map(row => row.date),
    ['2026-03-24', '2026-03-30'],
  );
  assert.deepEqual(
    filterHistoryByRange(history, { preset: 'month', today: '2026-03-30' }).map(row => row.date),
    ['2026-03-23', '2026-03-24', '2026-03-30'],
  );
  assert.deepEqual(
    filterHistoryByRange(history, { preset: 'all' }).map(row => row.date),
    history.map(row => row.date),
  );
});

test('every page open starts on week while retaining saved custom dates', () => {
  for (const preset of ['week', 'month', 'all', 'custom']) {
    assert.equal(loadSelection(JSON.stringify({ preset, from: '2026-03-24', to: '2026-03-30' })).preset, 'week');
  }
  assert.deepEqual(loadSelection(JSON.stringify({
    preset: 'custom',
    from: '2026-03-24',
    to: '2026-03-30',
  })), {
    preset: 'week',
    from: '2026-03-24',
    to: '2026-03-30',
  });
  assert.deepEqual(loadSelection(null), { preset: 'week', from: '', to: '' });
  assert.deepEqual(loadSelection(''), { preset: 'week', from: '', to: '' });
  assert.deepEqual(loadSelection('{invalid'), { preset: 'week', from: '', to: '' });
});

test('custom ranges include both endpoints and reject reversed or invalid dates', () => {
  assert.deepEqual(validateCustomRange('2026-03-24', '2026-03-30'), {
    valid: true,
    error: '',
  });
  assert.deepEqual(
    filterHistoryByRange(history, {
      preset: 'custom',
      from: '2026-03-24',
      to: '2026-03-30',
    }).map(row => row.date),
    ['2026-03-24', '2026-03-30'],
  );
  assert.equal(validateCustomRange('2026-03-31', '2026-03-30').valid, false);
  assert.equal(validateCustomRange('2026-02-30', '2026-03-30').valid, false);
  assert.deepEqual(
    filterHistoryByRange(history, {
      preset: 'custom',
      from: '2026-03-31',
      to: '2026-03-30',
    }),
    [],
  );
});

test('empty data and invalid range selections safely produce no points', () => {
  assert.deepEqual(filterHistoryByRange([], { preset: 'all' }), []);
  assert.deepEqual(filterHistoryByRange(null, { preset: 'week', today: '2026-03-30' }), []);
  assert.deepEqual(filterHistoryByRange([], {
    preset: 'custom',
    from: '',
    to: '',
  }), []);
  assert.deepEqual(scalePricePoints([]).points, []);
});

test('missing calendar days keep proportional spacing and split the median line', () => {
  const sparse = [
    { date: '2026-03-28', median: 16.4 },
    { date: '2026-03-30', median: 16.8 },
    { date: '2026-03-31', median: 16.7 },
  ];
  const scaled = scalePricePoints(sparse);
  const [first, second, third] = scaled.points;
  assert.ok(Math.abs((second.x - first.x) - (scaled.plot.width * 2 / 3)) < 0.001);
  assert.ok(Math.abs((third.x - second.x) - (scaled.plot.width / 3)) < 0.001);
  assert.deepEqual(
    splitContiguousSegments(scaled.points).map(segment => segment.map(point => point.date)),
    [['2026-03-28'], ['2026-03-30', '2026-03-31']],
  );
});

test('one-point ranges receive finite centered scaling', () => {
  const scaled = scalePricePoints([{ date: '2026-03-29', median: 16.5 }]);
  assert.equal(scaled.points.length, 1);
  assert.equal(scaled.points[0].x, scaled.plot.left + scaled.plot.width / 2);
  assert.ok(Number.isFinite(scaled.points[0].y));
  assert.ok(scaled.yDomain.max > scaled.yDomain.min);
});

test('mobile chart layout uses CSS-pixel dimensions and fewer ticks', () => {
  const options = getResponsiveChartOptions(254);
  assert.deepEqual(options, {
    width: 254,
    height: 111.125,
    padding: { left: 52, right: 8, top: 18, bottom: 38 },
    xTickCount: 2,
    yTickCount: 3,
  });

  const scaled = scalePricePoints(history, options);
  assert.equal(scaled.width, 254);
  assert.equal(scaled.height, 111.125);
  assert.equal(scaled.xTicks.length, 2);
  assert.equal(scaled.yTicks.length, 3);
  assert.ok(scaled.plot.width > 0);
  assert.ok(scaled.plot.height > 0);
});

test('chart layout defers instead of drawing at a zero or negative container width', () => {
  assert.equal(getResponsiveChartOptions(0), null);
  assert.equal(getResponsiveChartOptions(-1), null);
});
