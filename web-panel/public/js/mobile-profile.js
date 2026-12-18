(() => {
  const engine = document.getElementById('mobile-engine');
  if (!engine) return;

  const sshFields = [
    document.getElementById('mobile-ssh-options'),
    document.getElementById('mobile-ssh-connection-options'),
    document.getElementById('mobile-ssh-extra-options')
  ];
  const coreFields = document.getElementById('mobile-core-options');
  const sshServer = document.getElementById('mobile-server-ssh');
  const coreConfig = document.getElementById('mobile-core-config');

  const updateEngineFields = () => {
    const usesCore = engine.value === 'xray' || engine.value === 'v2ray';
    sshFields.forEach((element) => {
      if (element) element.hidden = usesCore;
    });
    if (coreFields) coreFields.hidden = !usesCore;
    if (sshServer) sshServer.required = !usesCore;
    if (coreConfig) coreConfig.required = usesCore;
  };

  engine.addEventListener('change', updateEngineFields);
  updateEngineFields();
})();
