const test = require('node:test');
const assert = require('node:assert/strict');
const { applyTrafficSample } = require('../lib/xuiMetrics');

const GIB = 1024 ** 3;

test('XUI usage mirrors the current traffic counters instead of keeping a stale cumulative value', () => {
  const sample = applyTrafficSample(
    { usage_gb: 0.5, last_up_bytes: 5 * GIB, last_down_bytes: 3 * GIB },
    { up: 6 * GIB, down: 4 * GIB }
  );
  assert.deepEqual(sample, {
    usageGb: 10,
    lastUpBytes: 6 * GIB,
    lastDownBytes: 4 * GIB
  });
});

test('XUI usage follows the current counters when 3x-ui resets traffic', () => {
  const sample = applyTrafficSample(
    { usage_gb: 4, last_up_bytes: 6 * GIB, last_down_bytes: 4 * GIB },
    { up: GIB / 4, down: GIB }
  );
  assert.deepEqual(sample, {
    usageGb: 1.25,
    lastUpBytes: GIB / 4,
    lastDownBytes: GIB
  });
});

test('XUI usage ignores missing or invalid traffic samples', () => {
  assert.equal(applyTrafficSample({ usage_gb: 0 }, null), null);
  assert.equal(applyTrafficSample({ usage_gb: 0 }, { up: null, down: 1 }), null);
  assert.equal(applyTrafficSample({ usage_gb: 0 }, { up: 'invalid', down: 1 }), null);
  assert.equal(applyTrafficSample({ usage_gb: 0 }, { up: -1, down: 1 }), null);
  assert.equal(applyTrafficSample({ usage_gb: 0 }, { up: 1.5, down: 1 }), null);
});
