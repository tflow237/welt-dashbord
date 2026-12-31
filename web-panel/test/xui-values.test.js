const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BYTES_PER_GB,
  parseQuotaGb,
  quotaGbToBytes,
  quotaBytesToGb,
  needsQuotaUnitRepair
} = require('../lib/xuiValues');

test('XUI quotas are stored as bytes by 3x-ui and parsed as whole GB in TFLOW', () => {
  assert.equal(parseQuotaGb('5'), 5);
  assert.equal(quotaGbToBytes(5), 5 * BYTES_PER_GB);
  assert.equal(quotaGbToBytes(null), 0);
});

test('XUI quota bytes convert to TFLOW GB, with zero representing unlimited', () => {
  assert.equal(quotaBytesToGb(BYTES_PER_GB), 1);
  assert.equal(quotaBytesToGb(0), null);
  assert.throws(() => quotaBytesToGb(-1), /Quota invalide/);
  assert.throws(() => quotaBytesToGb(1.5), /Quota invalide/);
});

test('XUI quota conversion rejects values outside the safe integer range', () => {
  assert.throws(() => parseQuotaGb(String(Number.MAX_SAFE_INTEGER)), /capacité prise en charge/);
  assert.throws(() => quotaGbToBytes(1.5), /capacité prise en charge/);
});

test('legacy XUI quota repair only matches the previous GB-as-bytes mistake', () => {
  assert.equal(needsQuotaUnitRepair('5', 5), true);
  assert.equal(needsQuotaUnitRepair(5 * BYTES_PER_GB, 5), false);
  assert.equal(needsQuotaUnitRepair(0, null), false);
});
