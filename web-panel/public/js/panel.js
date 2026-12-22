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
        if (!wasOpen) {
          const dropdown = menu.querySelector('.action-menu-dropdown');
          if (dropdown) {
            const rect = btn.getBoundingClientRect();
            dropdown.style.position = 'fixed';
            dropdown.style.right = 'auto';
            dropdown.style.top = `${Math.min(rect.bottom + 6, window.innerHeight - 320)}px`;
            dropdown.style.left = `${Math.max(8, rect.right - 220)}px`;
          }
          menu.classList.add('open');
        }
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
        const text = (typeof source.value === 'string' ? source.value : source.textContent).trim();
        const done = () => {
          showCopyToast(btn.dataset.copiedLabel || 'Copié !');
          document.querySelectorAll('.action-menu.open').forEach((m) => m.classList.remove('open'));
        };
        const fallback = () => {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          let copied = false;
          try { copied = document.execCommand('copy'); } catch { /* clipboard access may be denied */ }
          document.body.removeChild(ta);
          if (copied) done();
          else showCopyToast(btn.dataset.copyErrorLabel || 'Could not copy. Copy the text manually.');
        };
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(text).then(done).catch(fallback);
        } else {
          fallback();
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

  function formatSystemBytes(bytes) {
    return Number.isFinite(bytes) ? formatDataSize(bytes / Math.pow(1024, 3)) : '—';
  }

  function formatUptime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '—';
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const english = document.documentElement.lang === 'en';
    if (days > 0) return `${days}${english ? 'd' : 'j'} ${hours}h`;
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${hours}h ${minutes}m`;
  }

  function attachLiveSystemUpdates() {
    const root = document.querySelector('[data-live-system-url]');
    if (!root) return;

    const status = root.querySelector('[data-system-live-status]');
    let inFlight = false;
    const setMetric = (key, value, percent) => {
      const valueEl = root.querySelector(`[data-system-value="${key}"]`);
      if (valueEl) valueEl.textContent = value;
      const percentEl = root.querySelector(`[data-system-percent="${key}"]`);
      if (percentEl) percentEl.textContent = Number.isFinite(percent) ? `${Math.round(percent)}%` : '—';
      const bar = root.querySelector(`[data-system-bar="${key}"]`);
      if (bar) {
        const boundedPercent = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
        const level = boundedPercent >= 95 ? 'quota-bar-danger' : (boundedPercent >= 80 ? 'quota-bar-warning' : '');
        bar.style.width = `${boundedPercent}%`;
        bar.classList.toggle('quota-bar-warning', level === 'quota-bar-warning');
        bar.classList.toggle('quota-bar-danger', level === 'quota-bar-danger');
      }
    };

    const poll = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const response = await fetch(root.dataset.liveSystemUrl, {
          cache: 'no-store',
          headers: { Accept: 'application/json' }
        });
        if (!response.ok) throw new Error(`System metrics request failed (${response.status}).`);
        const data = await response.json();

        setMetric('cpu', Number.isFinite(data.cpuPercent) ? `${Math.round(data.cpuPercent)}%` : '—', data.cpuPercent);
        ['memory', 'swap', 'storage'].forEach((key) => {
          const metric = data[key];
          setMetric(
            key,
            metric ? `${formatSystemBytes(metric.usedBytes)} / ${formatSystemBytes(metric.totalBytes)}` : '—',
            metric ? metric.percent : null
          );
        });
        setMetric('load', Array.isArray(data.loadAverage)
          ? data.loadAverage.map((value) => Number(value).toFixed(2)).join(' / ')
          : '—');
        setMetric('uptime', formatUptime(data.uptimeSeconds));

        if (Array.isArray(data.services)) {
          const services = new Map(data.services.map((service) => [service.key, service.active]));
          root.querySelectorAll('[data-system-service-key]').forEach((element) => {
            const active = services.get(element.dataset.systemServiceKey);
            if (typeof active !== 'boolean') return;
            element.textContent = active ? element.dataset.activeLabel : element.dataset.inactiveLabel;
            element.classList.toggle('is-active', active);
            element.classList.toggle('is-inactive', !active);
          });
        }

        if (status && Number.isFinite(data.sampledAt)) {
          status.classList.remove('is-error');
          const sampledTime = new Intl.DateTimeFormat(document.documentElement.lang, {
            hour: '2-digit', minute: '2-digit', second: '2-digit'
          }).format(new Date(data.sampledAt * 1000));
          status.textContent = `${root.dataset.systemUpdatedLabel} ${sampledTime}`;
        }
      } catch (error) {
        if (status) {
          status.classList.add('is-error');
          status.textContent = root.dataset.systemErrorLabel;
        }
        console.error('Live system metrics refresh failed:', error);
      } finally {
        inFlight = false;
      }
    };

    poll();
    window.setInterval(poll, 10000);
  }

  function attachClientFilters() {
    document.querySelectorAll('[data-client-filters]').forEach((toolbar) => {
      if (toolbar.dataset.filtersAttached) return;
      const panel = toolbar.closest('.panel');
      const table = panel && panel.querySelector('[data-client-filter-table]');
      if (!table) return;
      toolbar.dataset.filtersAttached = '1';

      const rows = Array.from(table.querySelectorAll('[data-client-filter-row]'));
      const relatedRows = new Map();
      table.querySelectorAll('[data-client-filter-related]').forEach((row) => {
        const id = row.dataset.clientFilterRelated;
        if (!relatedRows.has(id)) relatedRows.set(id, []);
        relatedRows.get(id).push(row);
      });
      const search = toolbar.querySelector('[data-client-filter-search]');
      const typeFilter = toolbar.querySelector('[data-client-filter-type]');
      const count = toolbar.querySelector('[data-client-filter-count]');
      const chips = Array.from(toolbar.querySelectorAll('[data-client-filter-chip]'));
      const emptyState = panel.querySelector('[data-client-filter-empty]');
      let selectedStatus = 'all';

      const accountCounts = {
        all: rows.length,
        active: 0,
        online: 0,
        expired: 0,
        blocked: 0
      };
      rows.forEach((row) => {
        if (row.dataset.clientFilterStatus === 'active') accountCounts.active += 1;
        if (row.dataset.clientFilterOnline === '1') accountCounts.online += 1;
        if (row.dataset.clientFilterStatus === 'locked_expired') accountCounts.expired += 1;
        if (['locked_manual', 'locked_reseller', 'missing_remote'].includes(row.dataset.clientFilterStatus)) accountCounts.blocked += 1;
      });
      chips.forEach((chip) => {
        const chipCount = chip.querySelector('[data-client-filter-chip-count]');
        if (chipCount) chipCount.textContent = String(accountCounts[chip.dataset.clientFilterChip] || 0);
      });

      const applyFilters = () => {
        const query = search ? search.value.trim().toLocaleLowerCase(document.documentElement.lang) : '';
        const type = typeFilter ? typeFilter.value : '';
        let visible = 0;

        rows.forEach((row) => {
          const rowStatus = row.dataset.clientFilterStatus;
          const matchesStatus = selectedStatus === 'all'
            || (selectedStatus === 'active' && rowStatus === 'active')
            || (selectedStatus === 'online' && row.dataset.clientFilterOnline === '1')
            || (selectedStatus === 'expired' && rowStatus === 'locked_expired')
            || (selectedStatus === 'blocked' && ['locked_manual', 'locked_reseller'].includes(rowStatus));
          const matches = row.dataset.clientFilterIdentifier.toLocaleLowerCase(document.documentElement.lang).includes(query)
            && matchesStatus
            && (!type || row.dataset.clientFilterType === type);
          row.hidden = !matches;
          (relatedRows.get(row.dataset.clientFilterRow) || []).forEach((related) => {
            related.hidden = !matches;
          });
          if (matches) visible += 1;
        });

        if (count) count.textContent = `${count.dataset.countLabel}: ${visible}/${rows.length}`;
        if (emptyState) emptyState.hidden = visible !== 0;
      };

      document.addEventListener('live-client-online-status-updated', () => {
        const onlineChip = toolbar.querySelector('[data-client-filter-chip="online"] [data-client-filter-chip-count]');
        if (onlineChip) {
          onlineChip.textContent = String(rows.filter((row) => row.dataset.clientFilterOnline === '1').length);
        }
        applyFilters();
      });

      if (search) search.addEventListener('input', applyFilters);
      if (typeFilter) typeFilter.addEventListener('change', applyFilters);
      chips.forEach((chip) => {
        chip.addEventListener('click', () => {
          selectedStatus = chip.dataset.clientFilterChip;
          chips.forEach((item) => {
            const selected = item === chip;
            item.classList.toggle('is-selected', selected);
            item.setAttribute('aria-pressed', String(selected));
          });
          applyFilters();
        });
      });
      applyFilters();
    });
  }

  function attachGeneratedUsageLink() {
    const root = document.querySelector('[data-generated-usage-link]');
    if (!root) return;
    const token = root.dataset.token;
    const input = root.querySelector('[data-generated-usage-url]');
    const button = root.querySelector('[data-copy-generated-usage-link]');
    if (!/^[a-f0-9]{64}$/.test(token || '') || !input || !button) {
      console.error('Generated usage link is missing a valid token or control.');
      return;
    }

    const link = `${window.location.origin}/c/#${token}`;
    input.value = link;
    const clientId = Number(root.dataset.clientId);
    const copyInfo = Number.isSafeInteger(clientId) && clientId > 0
      ? document.getElementById(`copy-${clientId}`)
      : null;
    if (copyInfo && !copyInfo.textContent.includes(link)) {
      copyInfo.textContent = `${copyInfo.textContent.trimEnd()}\n\n🔗 ${root.dataset.copyUsageLabel}: ${link}\n`;
    }
    button.addEventListener('click', () => {
      const fallbackCopy = () => {
        input.focus();
        input.select();
        if (!document.execCommand('copy')) throw new Error('Clipboard copy was rejected.');
      };
      const copyOperation = navigator.clipboard && window.isSecureContext
        ? navigator.clipboard.writeText(link)
        : Promise.resolve().then(fallbackCopy);
      copyOperation.then(() => {
        showCopyToast(button.textContent.trim());
      }).catch((error) => {
        console.error('Could not copy generated usage link:', error);
        input.focus();
        input.select();
        showCopyToast(button.dataset.copyErrorLabel || 'Could not copy link.');
      });
    });
  }

  function updateLiveClientUsage(clients) {
    if (!Array.isArray(clients)) return;
    const rows = new Map();
    let onlineStatusChanged = false;
    document.querySelectorAll('[data-live-client-id]').forEach((row) => {
      rows.set(row.dataset.liveClientId, row);
    });
    clients.forEach((client) => {
      const id = `${client.type === 'xui' ? 'xui-' : ''}${Number(client.id)}`;
      if (!/^(?:xui-)?\d+$/.test(id)) return;
      const row = rows.get(id);
      if (!row) return;

      if (client.type === 'xui' && Number.isFinite(client.onlineCount)) {
        const isOnline = client.onlineCount > 0;
        const state = row.querySelector('[data-live-xui-online-state]');
        row.dataset.clientFilterOnline = isOnline ? '1' : '0';
        if (state) {
          state.textContent = isOnline ? state.dataset.onlineLabel : state.dataset.offlineLabel;
          state.classList.toggle('active', isOnline);
          state.classList.toggle('locked_manual', !isOnline);
          onlineStatusChanged = true;
        }
      } else if (client.type === 'ssh' && Number.isFinite(client.onlineCount)) {
        const onlineCount = row.querySelector('[data-live-ssh-online-count]');
        if (onlineCount) {
          onlineCount.textContent = `${client.onlineCount} / ${Number(client.maxConnections) || 0}`;
        }
      }

      if (client.usageGb == null || !Number.isFinite(client.usageGb)) return;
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
    if (onlineStatusChanged) document.dispatchEvent(new Event('live-client-online-status-updated'));
  }

  function updateLiveUsage(root, data) {
    if (Array.isArray(data.resellers)) {
      const byId = new Map(data.resellers.map((reseller) => [String(reseller.id), reseller]));
      document.querySelectorAll('[data-live-reseller-id]').forEach((row) => {
        const reseller = byId.get(row.dataset.liveResellerId);
        const cell = row.querySelector('[data-live-reseller-total]');
        const onlineCount = row.querySelector('[data-live-reseller-online-count]');
        if (!reseller) return;
        if (onlineCount && Number.isFinite(reseller.onlineClientCount)) {
          onlineCount.textContent = String(reseller.onlineClientCount);
        }
        if (cell) {
          const quota = row.dataset.liveResellerUnlimited === '1'
            ? row.dataset.liveUnlimitedLabel
            : formatDataSize(reseller.dataQuotaGb);
          cell.textContent = `${formatDataSize(reseller.consumedTotalGb)} / ${quota}`;
        }
        const remaining = row.querySelector('[data-live-reseller-remaining]');
        if (remaining) {
          remaining.textContent = reseller.dataQuotaGb == null
            ? row.dataset.liveUnlimitedLabel
            : formatDataSize(reseller.remainingQuotaGb);
        }
      });

      const totalQuota = data.resellers.reduce((sum, reseller) => sum + (reseller.dataQuotaGb || 0), 0);
      const hasUnlimited = data.resellers.some((reseller) => reseller.dataQuotaGb == null);
      const onlineTotal = root.querySelector('[data-live-online-total]');
      if (onlineTotal && Number.isFinite(data.onlineClientCount)) {
        onlineTotal.textContent = String(data.onlineClientCount);
      }
      const total = root.querySelector('[data-live-total]');
      if (total) {
        total.textContent = `${formatDataSize(data.consumedTotalGb)} / ${hasUnlimited ? '∞' : formatDataSize(totalQuota)}`;
      }
      const remainingTotal = root.querySelector('[data-live-remaining-total]');
      if (remainingTotal) {
        const remainingGb = data.resellers.reduce((sum, reseller) => sum + (reseller.remainingQuotaGb || 0), 0);
        remainingTotal.textContent = hasUnlimited
          ? remainingTotal.dataset.unlimitedLabel
          : formatDataSize(remainingGb);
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
      const remaining = root.querySelector('[data-live-remaining-quota]');
      if (remaining) {
        remaining.textContent = data.dataQuotaGb == null
          ? remaining.dataset.unlimitedLabel
          : formatDataSize(data.remainingQuotaGb);
      }
      const deleted = root.querySelector('[data-live-consumed-deleted]');
      if (deleted && Number.isFinite(data.consumedByDeletedGb)) {
        deleted.textContent = formatDataSize(data.consumedByDeletedGb);
      }
      const onlineCount = root.querySelector('[data-live-online-count]');
      if (onlineCount && Number.isFinite(data.onlineClientCount)) {
        onlineCount.textContent = String(data.onlineClientCount);
      }
      const onlineXuiCount = root.querySelector('[data-live-online-xui-count]');
      if (onlineXuiCount && Number.isFinite(data.onlineXuiClientCount)) {
        onlineXuiCount.textContent = String(data.onlineXuiClientCount);
      }
      updateLiveClientUsage([...(data.clients || []), ...(data.xuiClients || [])]);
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

  function attachXuiPanelSelectors() {
    document.querySelectorAll('[data-xui-panel-selector]').forEach((selector) => {
      const form = selector.closest('form');
      if (!form) return;
      const update = () => {
        form.querySelectorAll('[data-xui-panel-options]').forEach((options) => {
          const visible = options.dataset.xuiPanelOptions === selector.value;
          options.hidden = !visible;
          options.disabled = !visible;
        });
      };
      selector.addEventListener('change', update);
      update();
    });
  }

  function initAll() {
    attachPasswordToggles();
    attachActionMenus();
    attachCopyButtons();
    attachLiveSystemUpdates();
    attachClientFilters();
    attachGeneratedUsageLink();
    attachXuiPanelSelectors();
    attachLiveUsageUpdates();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAll);
  } else {
    initAll();
  }
})();
