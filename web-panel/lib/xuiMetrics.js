const GIB = 1024 ** 3;

function applyTrafficSample(account, traffic) {
  if (!traffic || traffic.up == null || traffic.down == null) return null;

  const up = Number(traffic.up);
  const down = Number(traffic.down);
  if (!Number.isSafeInteger(up) || up < 0 || !Number.isSafeInteger(down) || down < 0) return null;
  const previousUp = Math.max(0, Number(account.last_up_bytes) || 0);
  const previousDown = Math.max(0, Number(account.last_down_bytes) || 0);
  const deltaUp = up >= previousUp ? up - previousUp : up;
  const deltaDown = down >= previousDown ? down - previousDown : down;

  return {
    usageGb: (Number(account.usage_gb) || 0) + ((deltaUp + deltaDown) / GIB),
    lastUpBytes: up,
    lastDownBytes: down
  };
}

module.exports = { applyTrafficSample };
