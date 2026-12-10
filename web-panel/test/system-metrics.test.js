const assert = require('node:assert/strict');
const test = require('node:test');

const systemInfo = require('../lib/systemInfo');

test('memory information is parsed from Linux kB values into bytes', () => {
  const values = systemInfo.parseMeminfo([
    'MemTotal:       8000000 kB',
    'MemAvailable:   6000000 kB',
    'SwapTotal:      1000000 kB',
    'SwapFree:        750000 kB'
  ].join('\n'));

  assert.equal(values.get('MemTotal'), 8000000 * 1024);
  assert.equal(values.get('MemAvailable'), 6000000 * 1024);
  assert.equal(values.get('SwapFree'), 750000 * 1024);
});

test('CPU usage is calculated from elapsed counters and bounded to 0-100%', () => {
  const previous = systemInfo.parseCpuCounters('cpu 100 0 50 850 0 0 0 0');
  const current = systemInfo.parseCpuCounters('cpu 130 0 70 900 0 0 0 0');

  assert.deepEqual(previous, { total: 1000, idle: 850 });
  assert.equal(systemInfo.calculateCpuPercent(previous, current), 50);
  assert.equal(systemInfo.calculateCpuPercent(null, current), null);
});

test('CPU usage is unavailable when counters do not advance', () => {
  const counters = { total: 1000, idle: 900 };
  assert.equal(systemInfo.calculateCpuPercent(counters, counters), null);
});
