document.addEventListener('DOMContentLoaded', () => {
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
