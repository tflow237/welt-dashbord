// TFLOW - shared panel behaviors (loaded on every page via partials/head.ejs)

(function () {
  const EYE_OPEN = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5Z" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2.1" stroke="currentColor" stroke-width="1.4"/></svg>';
  const EYE_OFF = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M1 8s2.5-5 7-5c1.4 0 2.6.4 3.6 1M15 8s-2.5 5-7 5c-1.4 0-2.6-.4-3.6-1" stroke="currentColor" stroke-width="1.4"/><path d="M1.5 1.5l13 13" stroke="currentColor" stroke-width="1.4"/></svg>';

  function attachPasswordToggles() {
    document.querySelectorAll('input[type="password"]').forEach((input) => {
      if (input.dataset.toggleAttached) return;
      input.dataset.toggleAttached = '1';

      const wrapper = document.createElement('div');
      wrapper.className = 'password-field';
      input.parentNode.insertBefore(wrapper, input);
      wrapper.appendChild(input);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'password-toggle';
      btn.setAttribute('aria-label', 'Afficher le mot de passe');
      btn.tabIndex = -1;
      btn.innerHTML = EYE_OPEN;
      wrapper.appendChild(btn);

      btn.addEventListener('click', () => {
        const willShow = input.type === 'password';
        input.type = willShow ? 'text' : 'password';
        btn.innerHTML = willShow ? EYE_OFF : EYE_OPEN;
        btn.setAttribute('aria-label', willShow ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
      });
    });
  }

  function attachActionMenus() {
    document.querySelectorAll('[data-menu-toggle]').forEach((btn) => {
      if (btn.dataset.menuAttached) return;
      btn.dataset.menuAttached = '1';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const menu = btn.closest('.action-menu');
        const wasOpen = menu.classList.contains('open');
        document.querySelectorAll('.action-menu.open').forEach((m) => m.classList.remove('open'));
        if (!wasOpen) menu.classList.add('open');
      });
    });
    document.addEventListener('click', () => {
      document.querySelectorAll('.action-menu.open').forEach((m) => m.classList.remove('open'));
    });
  }

  function showCopyToast(message) {
    let toast = document.querySelector('.copy-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'copy-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => toast.classList.remove('show'), 1800);
  }

  function attachCopyButtons() {
    document.querySelectorAll('[data-copy-target]').forEach((btn) => {
      if (btn.dataset.copyAttached) return;
      btn.dataset.copyAttached = '1';
      btn.addEventListener('click', () => {
        const source = document.getElementById(btn.dataset.copyTarget);
        if (!source) return;
        const text = source.textContent.trim();
        const done = () => {
          showCopyToast(btn.dataset.copiedLabel || 'Copié !');
          document.querySelectorAll('.action-menu.open').forEach((m) => m.classList.remove('open'));
        };
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(text).then(done).catch(done);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand('copy'); } catch { /* best effort */ }
          document.body.removeChild(ta);
          done();
        }
      });
    });
  }

  function formatDataSize(gb) {
    if (typeof gb !== 'number' || !Number.isFinite(gb)) return '—';
    const english = document.documentElement.lang === 'en';
    const units = english ? ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB'] : ['octets', 'Ko', 'Mo', 'Go', 'To', 'Po'];
    const sign = gb < 0 ? '-' : '';
    let value = Math.abs(gb) * Math.pow(1024, 3);
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    const decimals = unit === 0 ? 0 : (value < 10 ? 2 : 1);
    const rounded = unit === 0 ? Math.round(value) : Number(value.toFixed(decimals));
    return `${sign}${rounded} ${units[unit]}`;
  }

  function updateLiveClientUsage(clients) {
    if (!Array.isArray(clients)) return;
    const rows = new Map();
    document.querySelectorAll('[data-live-client-id]').forEach((row) => {
      rows.set(row.dataset.liveClientId, row);
    });
    clients.forEach((client) => {
      const id = String(Number(client.id));
      if (!/^\d+$/.test(id) || client.usageGb == null || !Number.isFinite(client.usageGb)) return;
      const row = rows.get(id);
      if (!row) return;

      const usage = row.querySelector('[data-live-client-usage]');
      if (usage) usage.textContent = formatDataSize(client.usageGb);

      const quota = Number(client.quotaGb);
      const fill = row.querySelector('[data-live-quota-fill]');
      const percent = row.querySelector('[data-live-quota-pct]');
      if (!fill || !percent || !Number.isFinite(quota) || quota <= 0) return;

      const ratio = Math.max(0, client.usageGb / quota);
      const pct = Math.min(100, Math.round(ratio * 100));
      const level = pct >= 100 ? 'quota-bar-danger' : (pct >= 80 ? 'quota-bar-warning' : '');
      fill.style.width = `${Math.min(100, ratio * 100)}%`;
      percent.textContent = `${pct}%`;
      ['quota-bar-warning', 'quota-bar-danger'].forEach((name) => {
        fill.classList.toggle(name, name === level);
        percent.classList.toggle(name, name === level);
      });
    });
  }

  function updateLiveUsage(root, data) {
    if (Array.isArray(data.resellers)) {
      const byId = new Map(data.resellers.map((reseller) => [String(reseller.id), reseller]));
      document.querySelectorAll('[data-live-reseller-id]').forEach((row) => {
        const reseller = byId.get(row.dataset.liveResellerId);
        const cell = row.querySelector('[data-live-reseller-total]');
        if (!reseller || !cell) return;
        const quota = row.dataset.liveResellerUnlimited === '1'
          ? row.dataset.liveUnlimitedLabel
          : formatDataSize(reseller.dataQuotaGb);
        cell.textContent = `${formatDataSize(reseller.consumedTotalGb)} / ${quota}`;
      });

      const totalQuota = data.resellers.reduce((sum, reseller) => sum + (reseller.dataQuotaGb || 0), 0);
      const hasUnlimited = data.resellers.some((reseller) => reseller.dataQuotaGb == null);
      const total = root.querySelector('[data-live-total]');
      if (total) {
        total.textContent = `${formatDataSize(data.consumedTotalGb)} / ${hasUnlimited ? '∞' : formatDataSize(totalQuota)}`;
      }
    } else {
      const total = root.querySelector('[data-live-total]');
      if (total && Number.isFinite(data.consumedTotalGb)) {
        const quota = data.dataQuotaGb;
        total.textContent = `${formatDataSize(data.consumedTotalGb)} / ${quota == null ? '∞' : formatDataSize(quota)}`;
        const bar = root.querySelector('[data-live-total-bar]');
        if (bar && Number.isFinite(quota) && quota > 0) {
          bar.style.width = `${Math.min(100, Math.max(0, (data.consumedTotalGb / quota) * 100))}%`;
        }
      }
      const deleted = root.querySelector('[data-live-consumed-deleted]');
      if (deleted && Number.isFinite(data.consumedByDeletedGb)) {
        deleted.textContent = formatDataSize(data.consumedByDeletedGb);
      }
      updateLiveClientUsage(data.clients);
    }

    const status = root.querySelector('[data-live-updated]');
    if (!status) return;
    status.classList.remove('is-stale', 'is-error');
    if (!Number.isFinite(data.sampledAt)) {
      status.textContent = status.dataset.waitingLabel;
      return;
    }
    const sampledAt = new Date(data.sampledAt * 1000);
    const time = new Intl.DateTimeFormat(document.documentElement.lang, {
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).format(sampledAt);
    const ageSeconds = Math.max(0, (Date.now() - sampledAt.getTime()) / 1000);
    if (ageSeconds > 30) {
      status.classList.add('is-stale');
      status.textContent = `${status.dataset.staleLabel} — ${time}`;
    } else {
      status.textContent = `${status.dataset.updatedLabel} ${time}`;
    }
  }

  function attachLiveUsageUpdates() {
    const root = document.querySelector('[data-live-usage-url]');
    if (!root) return;

    const status = root.querySelector('[data-live-updated]');
    let inFlight = false;
    const poll = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const response = await fetch(root.dataset.liveUsageUrl, {
          cache: 'no-store',
          headers: { Accept: 'application/json' }
        });
        if (!response.ok) throw new Error(`Live usage request failed (${response.status}).`);
        updateLiveUsage(root, await response.json());
      } catch (error) {
        if (status) {
          status.classList.remove('is-stale');
          status.classList.add('is-error');
          status.textContent = status.dataset.errorLabel;
        }
        console.error('Live usage refresh failed:', error);
      } finally {
        inFlight = false;
      }
    };

    poll();
    window.setInterval(poll, 5000);
  }

  function initAll() {
    attachPasswordToggles();
    attachActionMenus();
    attachCopyButtons();
    attachLiveUsageUpdates();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAll);
  } else {
    initAll();
  }
})();
