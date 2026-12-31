const GIB = 1024 ** 3;

function applyTrafficSample(account, traffic) {
  if (!traffic || traffic.up == null || traffic.down == null) return null;

  const up = Number(traffic.up);
  const down = Number(traffic.down);
  if (!Number.isSafeInteger(up) || up < 0 || !Number.isSafeInteger(down) || down < 0) return null;

  return {
    usageGb: (up + down) / GIB,
    lastUpBytes: up,
    lastDownBytes: down
  };
}

module.exports = { applyTrafficSample };
