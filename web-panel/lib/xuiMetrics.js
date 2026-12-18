const GIB = 1024 ** 3;

function applyTrafficSample(account, traffic) {
  if (!traffic || !Number.isFinite(Number(traffic.up)) || !Number.isFinite(Number(traffic.down))) return null;

  const up = Math.max(0, Number(traffic.up));
  const down = Math.max(0, Number(traffic.down));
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
