/* Task REC — boot sequence (owner: ui). Runs last.
 * 1. shell (#app → header + #tr-view)   2. app icon (desktop.app.dock.setIcon)
 * 3. await TR.store.ready               4. TR.auth.require() (login/setup) — skipped when TR.auth is absent
 * 5. cfg → accent/name/logo             6. go('areas')
 * TR.boot.login() re-runs 4–6 (after "Sair" or a session timeout). TR.boot.iconDataUrl(size) → PNG data URL.
 */
(() => {
  const TR = window.TR;
  const ui = TR.ui;
  const boot = (TR.boot = TR.boot || {});

  /* ---------- app icon: #lg-icon drawn on a canvas ---------- */
  boot.iconDataUrl = async (size = 256) => {
    const sym = document.getElementById('lg-icon');
    if (!sym) return null;
    const vb = sym.getAttribute('viewBox') || '0 0 512 512';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${size}" height="${size}">${sym.innerHTML}</svg>`;
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode();
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    c.getContext('2d').drawImage(img, 0, 0, size, size);
    return c.toDataURL('image/png');
  };
  async function setAppIcon() {
    try {
      const desktop = await TR.use('desktop');
      if (!desktop?.app?.dock?.setIcon) return;
      const url = await boot.iconDataUrl(256);
      if (url) await desktop.app.dock.setIcon(url);
    } catch (e) { console.warn('[boot] app icon', e?.message || e); }
  }

  /* ---------- friendly global errors ---------- */
  let lastToast = 0;
  function notify(reason) {
    if (!reason) return;
    if (reason.code === 'cancelled' || reason.name === 'AbortError') return;
    const now = Date.now();
    if (now - lastToast < 5000) return;
    lastToast = now;
    const code = typeof reason.code === 'string' ? reason.code : '';
    if (code === 'read_only' && TR.store?.errorText) { ui.toast(TR.store.errorText(reason), { kind: 'info', ms: 7000 }); return; } // a Viewer's write
    const known = code && TR.ai?.errorText && /^(not_granted|sampling_disabled|not_declared|capability_disabled|capability_removed|rate_limited|session_expired|refused|invalid_json|upstream_error|unavailable|prompt_too_large|image_rejected)$/.test(code);
    ui.toast(known ? TR.ai.errorText(code) : 'Algo deu errado aqui. Se alguma coisa não funcionou, tente de novo. Se continuar, feche e abra o Task REC.', { kind: 'err' });
  }
  window.addEventListener('unhandledrejection', (ev) => {
    console.error('[Task REC] erro não tratado:', ev.reason);
    notify(ev.reason || {});
  });
  window.addEventListener('error', (ev) => {
    if (!ev.error) return; // resource errors and cross-origin "Script error." are not ours to report
    console.error('[Task REC] erro:', ev.error);
    notify(ev.error);
  });

  /* ---------- login → home ---------- */
  let loginRun = null;
  boot.login = () => {
    if (loginRun) return loginRun;
    loginRun = (async () => {
      if (TR.auth?.require) {
        try { await TR.auth.require(); } catch (e) {
          console.error('[boot] auth.require', e);
          ui.toast('Não consegui conferir o seu acesso. Feche e abra o Task REC; se continuar, fale com o administrador.', { kind: 'err', ms: 0 });
          return;
        }
      }
      ui.clearHistory?.();
      await ui.reloadCfg();
      ui.refreshHeader();
      await ui.go('areas', {}, { replace: true });
    })().finally(() => { loginRun = null; });
    return loginRun;
  };

  async function start() {
    const { view } = ui.mount(document.getElementById('app'));
    ui.applyCfg(); // preset accent before anything is drawn
    ui.loading(view, 'Abrindo o Task REC…');
    setAppIcon();
    if (TR.store?.ready) {
      try { await TR.store.ready; } catch (e) {
        console.error('[boot] store', e);
        ui.toast('Não consegui abrir os dados do Task REC. Alguns itens podem não aparecer agora.', { kind: 'err' });
      }
    }
    await ui.reloadCfg();
    await boot.login();
    TR.bus?.on('auth:changed', (d) => {
      // session ended elsewhere (timeout, another tab): back to login
      if (TR.auth && !d?.member && !loginRun && !['login', 'setup'].includes(ui.current?.name)) boot.login();
    });
  }
  boot.started = start().catch((e) => {
    console.error('[boot] start', e);
    ui.toast('O Task REC não abriu direito. Feche e abra de novo.', { kind: 'err', ms: 0 });
  });
})();
