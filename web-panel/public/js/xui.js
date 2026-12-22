document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-copy-vless-id]').forEach((button) => {
    button.addEventListener('click', async () => {
      const originalLabel = button.dataset.copyLabel;
      const fallbackCopy = (text) => {
        const input = document.createElement('textarea');
        input.value = text;
        input.setAttribute('readonly', '');
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        const copied = document.execCommand('copy');
        input.remove();
        if (!copied) throw new Error(button.dataset.errorLabel);
      };

      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      try {
        const response = await fetch(`/reseller/xui/clients/${encodeURIComponent(button.dataset.clientId)}/vless-id`, {
          headers: { Accept: 'application/json' },
          credentials: 'same-origin'
        });
        let payload = {};
        try {
          payload = await response.json();
        } catch {
          throw new Error(button.dataset.errorLabel);
        }
        if (!response.ok || !payload.uuid) throw new Error(payload.error || button.dataset.errorLabel);
        if (navigator.clipboard && window.isSecureContext) {
          try {
            await navigator.clipboard.writeText(payload.uuid);
          } catch {
            fallbackCopy(payload.uuid);
          }
        } else {
          fallbackCopy(payload.uuid);
        }
        button.textContent = button.dataset.copiedLabel;
        window.setTimeout(() => { button.textContent = originalLabel; }, 1800);
      } catch (error) {
        button.textContent = error.message || button.dataset.errorLabel;
        window.setTimeout(() => { button.textContent = originalLabel; }, 2400);
      } finally {
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
    });
  });

  document.querySelectorAll('[data-xui-client-create-form]').forEach((form) => {
    const inboundSelect = form.querySelector('[data-xui-client-inbound]');
    const mobileEngineSelect = form.querySelector('[data-xui-client-mobile-engine]');
    if (!inboundSelect || !mobileEngineSelect) return;

    const updateMobileEngines = () => {
      const selectedInbound = inboundSelect.options[inboundSelect.selectedIndex];
      const availableEngines = ((selectedInbound && selectedInbound.dataset.mobileEngines) || '')
        .split(',')
        .filter(Boolean);
      for (const option of mobileEngineSelect.options) {
        option.disabled = !availableEngines.includes(option.value);
      }
      mobileEngineSelect.disabled = availableEngines.length === 0;
      if (availableEngines.includes(mobileEngineSelect.value)) return;
      const firstAvailable = Array.from(mobileEngineSelect.options)
        .find((option) => availableEngines.includes(option.value));
      if (firstAvailable) mobileEngineSelect.value = firstAvailable.value;
    };

    inboundSelect.addEventListener('change', updateMobileEngines);
    updateMobileEngines();
  });

  document.querySelectorAll('[data-xui-config-form]').forEach((form) => {
    const editor = form.querySelector('[data-xui-config]');
    const status = form.querySelector('[data-xui-config-status]');
    const formatButton = form.querySelector('[data-xui-format]');
    if (!editor || !status) return;

    const validate = () => {
      try {
        const inbound = JSON.parse(editor.value);
        if (!inbound || typeof inbound !== 'object' || Array.isArray(inbound) ||
            typeof inbound.protocol !== 'string' || !inbound.protocol.trim() ||
            !Number.isInteger(inbound.port) || inbound.port < 1 || inbound.port > 65535 ||
            (inbound.enable !== undefined && typeof inbound.enable !== 'boolean')) {
          throw new Error('invalid');
        }
        editor.setAttribute('aria-invalid', 'false');
        editor.setCustomValidity('');
        status.textContent = form.dataset.validMessage;
        status.classList.remove('is-invalid');
        status.classList.add('is-valid');
        return true;
      } catch {
        editor.setAttribute('aria-invalid', 'true');
        editor.setCustomValidity(form.dataset.invalidMessage);
        status.textContent = form.dataset.invalidMessage;
        status.classList.remove('is-valid');
        status.classList.add('is-invalid');
        return false;
      }
    };

    editor.addEventListener('input', validate);
    if (formatButton) {
      formatButton.addEventListener('click', () => {
        try {
          editor.value = JSON.stringify(JSON.parse(editor.value), null, 2);
        } catch {
          validate();
          editor.focus();
          return;
        }
        validate();
      });
    }
    form.addEventListener('submit', (event) => {
      if (!validate()) {
        event.preventDefault();
        editor.focus();
      }
    });
    validate();
  });
});
