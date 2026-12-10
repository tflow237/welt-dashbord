// OS name / public IP / uptime for the admin System page - the same three facts the
// terminal panel's banner shows. Public IP is cached in-process (fetched once per server
// start) since it practically never changes and re-fetching on every page load would add
// needless external-network latency to opening this page.
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

let cachedServerIp = null;
let previousCpuCounters = null;

function parseMeminfo(raw) {
  const values = new Map();
  raw.split('\n').forEach((line) => {
    const match = line.match(/^([A-Za-z_()]+):\s+(\d+)\s+kB$/);
    if (match) values.set(match[1], Number(match[2]) * 1024);
  });
  return values;
}

function parseCpuCounters(raw) {
  const line = raw.split('\n').find((entry) => entry.startsWith('cpu '));
  if (!line) return null;
  const values = line.trim().split(/\s+/).slice(1).map(Number);
  if (values.length < 4 || values.some((value) => !Number.isFinite(value))) return null;
  return {
    total: values.reduce((sum, value) => sum + value, 0),
    idle: values[3] + (values[4] || 0)
  };
}

function calculateCpuPercent(previous, current) {
  if (!previous || !current) return null;
  const totalDelta = current.total - previous.total;
  const idleDelta = current.idle - previous.idle;
  if (totalDelta <= 0 || idleDelta < 0) return null;
  return Math.min(100, Math.max(0, ((totalDelta - idleDelta) / totalDelta) * 100));
}

function readCpuPercent() {
  let current;
  try {
    current = parseCpuCounters(fs.readFileSync('/proc/stat', 'utf8'));
  } catch {
    return null;
  }
  if (!current) return null;
  const percent = calculateCpuPercent(previousCpuCounters, current);
  previousCpuCounters = current;
  return percent;
}

function readMemoryMetrics() {
  try {
    const values = parseMeminfo(fs.readFileSync('/proc/meminfo', 'utf8'));
    const totalBytes = values.get('MemTotal');
    const availableBytes = values.get('MemAvailable')
      ?? ['MemFree', 'Buffers', 'Cached'].reduce((sum, key) => sum + (values.get(key) || 0), 0);
    const swapTotalBytes = values.get('SwapTotal') || 0;
    const swapFreeBytes = values.get('SwapFree') || 0;
    if (!totalBytes) return { memory: null, swap: null };
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
    return {
      memory: { usedBytes, totalBytes, percent: (usedBytes / totalBytes) * 100 },
      swap: {
        usedBytes: swapUsedBytes,
        totalBytes: swapTotalBytes,
        percent: swapTotalBytes ? (swapUsedBytes / swapTotalBytes) * 100 : null
      }
    };
  } catch {
    return { memory: null, swap: null };
  }
}

function readDiskMetrics() {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const stats = fs.statfsSync('/');
    const totalBytes = stats.blocks * stats.bsize;
    const availableBytes = stats.bavail * stats.bsize;
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    return { usedBytes, totalBytes, percent: (usedBytes / totalBytes) * 100 };
  } catch {
    return null;
  }
}

function isSystemdActive(unit) {
  try {
    execFileSync('systemctl', ['is-active', '--quiet', unit], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function isAnySystemdUnitActive(units) {
  return units.some(isSystemdActive);
}

function getServiceStatuses() {
  return [
    { key: 'ssh', active: isAnySystemdUnitActive(['ssh.service', 'sshd.service']) },
    { key: 'limiter', active: isSystemdActive('novaxtunnel-limiter.service') },
    { key: 'haproxy', active: isSystemdActive('haproxy.service') },
    { key: 'zivpn', active: isSystemdActive('zivpn.service') },
    { key: 'pyproxy', active: isAnySystemdUnitActive(['pyproxy-socks.service', 'pyproxy-ws.service']) },
    { key: 'web', active: isSystemdActive('novaxpanel.service') }
  ];
}

function getServerMetrics() {
  const memory = readMemoryMetrics();
  return {
    cpuPercent: readCpuPercent(),
    memory: memory.memory,
    swap: memory.swap,
    storage: readDiskMetrics(),
    loadAverage: os.loadavg(),
    uptimeSeconds: Math.floor(os.uptime()),
    services: getServiceStatuses(),
    sampledAt: Math.floor(Date.now() / 1000)
  };
}

function getOsName() {
  try {
    const raw = fs.readFileSync('/etc/os-release', 'utf8');
    const match = raw.match(/^PRETTY_NAME="(.+)"$/m);
    if (match) return match[1];
  } catch { /* not on Linux, or file missing */ }
  return `${os.type()} ${os.release()}`;
}

function getServerIp() {
  if (cachedServerIp) return cachedServerIp;
  try {
    cachedServerIp = execFileSync('curl', ['-s', '-4', '--max-time', '3', 'icanhazip.com'])
      .toString().trim();
  } catch { /* offline, or curl unavailable */ }
  if (!cachedServerIp) {
    const nets = os.networkInterfaces();
    for (const iface of Object.values(nets)) {
      for (const addr of iface || []) {
        if (addr.family === 'IPv4' && !addr.internal) { cachedServerIp = addr.address; break; }
      }
      if (cachedServerIp) break;
    }
  }
  if (!cachedServerIp) cachedServerIp = 'unavailable';
  return cachedServerIp;
}

// Formats os.uptime() (seconds) the same way as the terminal panel's `uptime -p` (e.g.
// "3 days, 4 hours, 12 minutes") so both panels read consistently.
function getUptime() {
  let totalSeconds = Math.floor(os.uptime());
  const days = Math.floor(totalSeconds / 86400); totalSeconds -= days * 86400;
  const hours = Math.floor(totalSeconds / 3600); totalSeconds -= hours * 3600;
  const minutes = Math.floor(totalSeconds / 60);

  const parts = [];
  if (days > 0) parts.push(`${days} day${days !== 1 ? 's' : ''}`);
  if (hours > 0) parts.push(`${hours} hour${hours !== 1 ? 's' : ''}`);
  if (minutes > 0 || parts.length === 0) parts.push(`${minutes} minute${minutes !== 1 ? 's' : ''}`);
  return parts.join(', ');
}

module.exports = {
  getOsName,
  getServerIp,
  getUptime,
  parseMeminfo,
  parseCpuCounters,
  calculateCpuPercent,
  getServerMetrics
};
