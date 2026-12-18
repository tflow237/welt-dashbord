(function () {
  const root = document.querySelector('[data-public-usage]');
  if (!root) return;

  const status = root.querySelector('[data-usage-status]');
  const content = root.querySelector('[data-usage-content]');
  const refreshButton = root.querySelector('[data-refresh]');
  const alertsButton = root.querySelector('[data-enable-alerts]');
  const alertStatus = root.querySelector('[data-alert-status]');
  const lang = document.documentElement.lang === 'en' ? 'en' : 'fr';
  const token = window.location.hash.slice(1);
  const alertKey = `tflowUsageAlerts:${token.slice(-16)}`;
  const pollIntervalMs = 15 * 60 * 1000;
  const milestoneBytes = 500 * 1024 * 1024;
  let inFlight = false;
  let isInitialLoad = true;
  let terminalError = false;
  let lastFetchAt = 0;

  function formatDataSize(gb) {
    if (typeof gb !== 'number' || !Number.isFinite(gb)) return '—';
    const units = lang === 'en'
      ? ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB']
      : ['octets', 'Ko', 'Mo', 'Go', 'To', 'Po'];
    let value = Math.max(0, gb) * Math.pow(1024, 3);
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    const rounded = unit === 0 ? Math.round(value) : Number(value.toFixed(value < 10 ? 2 : 1));
    return `${rounded} ${units[unit]}`;
  }

  function showStatus(message, isError) {
    status.hidden = false;
    status.classList.toggle('is-error', Boolean(isError));
    status.textContent = message;
    const spinner = status.querySelector('.status-spinner');
    if (spinner) spinner.hidden = Boolean(isError);
  }

  function getStored(key) {
    try {
      return window.localStorage.getItem(`${alertKey}:${key}`);
    } catch (error) {
      console.warn('Could not read usage-alert state:', error);
      return null;
    }
  }

  function setStored(key, value) {
    try {
      window.localStorage.setItem(`${alertKey}:${key}`, String(value));
    } catch (error) {
      console.warn('Could not save usage-alert state:', error);
    }
  }

  function alertsEnabled() {
    return getStored('enabled') === 'true'
      && 'Notification' in window
      && Notification.permission === 'granted';
  }

  function notify(message) {
    if (!alertsEnabled()) return false;
    try {
      new Notification('TFLOW — ' + root.dataset.title, { body: message });
      return true;
    } catch (error) {
      console.error('Could not display usage notification:', error);
      alertStatus.textContent = root.dataset.alertsUnavailable;
      return false;
    }
  }

  function checkAlerts(snapshot) {
    const usedGb = snapshot.usedGb;
    const quotaGb = snapshot.quotaGb;
    if (!alertsEnabled() || !Number.isFinite(usedGb)) return;

    const usedBytes = usedGb * Math.pow(1024, 3);
    const previousBytes = Number(getStored('last-used-bytes'));
    if (Number.isFinite(previousBytes) && usedBytes > previousBytes) {
      const previousMilestone = Math.floor(previousBytes / milestoneBytes);
      const currentMilestone = Math.floor(usedBytes / milestoneBytes);
      if (currentMilestone > previousMilestone) {
        const milestone = formatDataSize((currentMilestone * milestoneBytes) / Math.pow(1024, 3));
        notify(root.dataset.alertMilestone.replace('%s', milestone));
      }
    }
    setStored('last-used-bytes', usedBytes);

    if (Number.isFinite(quotaGb) && quotaGb >= 0) {
      const remainingGb = Math.max(0, quotaGb - usedGb);
      const isLow = remainingGb <= Math.max(0.5, quotaGb * 0.1);
      const wasLow = getStored('low-quota') === 'true';
      if (isLow && !wasLow) notify(root.dataset.alertLowQuota);
      setStored('low-quota', isLow);
    }

    if (snapshot.expiryDate) {
      const expiry = new Date(`${snapshot.expiryDate}T23:59:59Z`).getTime();
      const timeLeft = expiry - Date.now();
      const isNearExpiry = timeLeft > 0 && timeLeft <= 24 * 60 * 60 * 1000;
      if (isNearExpiry && getStored('expiry-date') !== snapshot.expiryDate) {
        notify(root.dataset.alertExpiry);
        setStored('expiry-date', snapshot.expiryDate);
      }
    }
  }

  function renderSnapshot(snapshot) {
    const name = root.querySelector('[data-account-name]');
    const used = root.querySelector('[data-quota-used]');
    const remaining = root.querySelector('[data-quota-remaining]');
    const expiry = root.querySelector('[data-account-expiry]');
    const ring = root.querySelector('[data-quota-ring]');
    const fill = root.querySelector('[data-quota-fill]');
    const usageLabel = root.querySelector('.usage-line > span');
    name.textContent = snapshot.name;

    let ratio = 0;
    if (Number.isFinite(snapshot.usedGb)) {
      const usedText = formatDataSize(snapshot.usedGb);
      const quotaText = snapshot.quotaGb == null
        ? root.dataset.unlimitedLabel
        : formatDataSize(snapshot.quotaGb);
      used.textContent = `${usedText} / ${quotaText}`;
      if (snapshot.quotaGb == null) {
        remaining.textContent = root.dataset.unlimitedLabel;
      } else {
        const remainingGb = Math.max(0, snapshot.quotaGb - snapshot.usedGb);
        remaining.textContent = formatDataSize(remainingGb);
        ratio = snapshot.quotaGb > 0
          ? Math.min(1, Math.max(0, snapshot.usedGb / snapshot.quotaGb))
          : 0;
      }
    } else {
      const quotaText = snapshot.quotaGb == null
        ? root.dataset.unlimitedLabel
        : formatDataSize(snapshot.quotaGb);
      used.textContent = `${root.dataset.unavailableLabel} / ${quotaText}`;
      remaining.textContent = root.dataset.unavailableLabel;
    }

    const percent = Math.round(ratio * 100);
    ring.style.setProperty('--usage-progress', `${percent}%`);
    ring.setAttribute('aria-label', `${root.dataset.remainingLabel}: ${remaining.textContent}`);
    fill.style.width = `${percent}%`;
    usageLabel.textContent = root.dataset.usedLabel;

    if (snapshot.expiryDate) {
      const date = new Date(`${snapshot.expiryDate}T00:00:00Z`);
      expiry.textContent = Number.isNaN(date.getTime())
        ? snapshot.expiryDate
        : new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
    } else {
      expiry.textContent = root.dataset.neverLabel;
    }

    root.querySelector('[data-updated-at]').textContent =
      `${root.dataset.updatedLabel} ${new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(new Date())}`;
  }

  async function loadSnapshot() {
    if (inFlight || document.hidden || terminalError) return;
    inFlight = true;
    if (refreshButton) refreshButton.disabled = true;
    try {
      if (!/^[a-f0-9]{64}$/.test(token)) {
        terminalError = true;
        throw new Error(root.dataset.invalidMessage);
      }
      const response = await fetch(root.dataset.endpoint, {
        method: 'POST',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
        },
        body: new URLSearchParams({ token }).toString()
      });
      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 404) terminalError = true;
        throw new Error(payload.error || root.dataset.loadError);
      }

      renderSnapshot(payload);
      checkAlerts(payload);
      content.hidden = false;
      status.hidden = true;
      lastFetchAt = Date.now();
      isInitialLoad = false;
    } catch (error) {
      console.error('Public usage refresh failed:', error);
      showStatus(error instanceof Error ? error.message : root.dataset.loadError, true);
      if (isInitialLoad || terminalError) content.hidden = true;
    } finally {
      inFlight = false;
      if (refreshButton) refreshButton.disabled = false;
    }
  }

  if (alertsButton) {
    alertsButton.addEventListener('click', async () => {
      if (!window.isSecureContext || !('Notification' in window)) {
        alertStatus.textContent = root.dataset.alertsUnavailable;
        return;
      }
      try {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          alertStatus.textContent = root.dataset.alertsDenied;
          return;
        }
        setStored('enabled', true);
        alertStatus.textContent = root.dataset.alertsEnabled;
        await loadSnapshot();
      } catch (error) {
        console.error('Could not enable usage notifications:', error);
        alertStatus.textContent = root.dataset.alertsUnavailable;
      }
    });
  }

  if (refreshButton) refreshButton.addEventListener('click', loadSnapshot);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastFetchAt >= pollIntervalMs) loadSnapshot();
  });
  window.setInterval(loadSnapshot, pollIntervalMs);
  loadSnapshot();
})();
