/* Review fixes of the data node (round 2): read-only Viewers (PLAT-2), "install the app" on the auth
 * screens of a web viewer (PLAT-3), shared db-backed files when the assets capability is missing
 * (PLAT-5), pt-BR instead of the platform's English error text (PLAT-9).
 * node tests/data/fixes.test.js   (TR_HTML = build to test; screenshots in tests/data/shots/) */
const { check, summary, launch, shot, waitView, chromium } = require('./lib');

const READ_ONLY = /só tem acesso para ver/;
const ENGLISH = /not allowed|this level|mock:|forced|permission/i;
// window.claude stub: only the namespaces a test needs (db/assets come from the mocks)
const claudeStub = (o) => `window.claude = { use: async (n) => (${o})[n] || null };`;

async function fillSetup(page) {
  await page.fill('#su-company', 'Horizonte Contabilidade');
  await page.fill('#su-name', 'Rebeca Souza');
  await page.fill('#su-pw', 'cafe com leite');
  await page.fill('#su-pw2', 'cafe com leite');
}

async function readOnlyByCan(browser) {
  console.log('\n== PLAT-2: user.can("data.write") === false → read-only from the start');
  const { page, errors, close } = await launch('mock', { browser, serve: true,
    init: claudeStub(`{ user: { can: async (c) => (c === 'data.write' ? false : null) } }`) });
  await waitView(page, 'setup');
  const st = await page.evaluate(async () => {
    const out = { ro: TR.store.readOnly };
    try { await TR.store.set('t_x/a', { a: 1 }); out.write = 'ok'; } catch (e) { out.write = e.code; out.text = TR.store.errorText(e); }
    try { await TR.store.uploadAsset(new Blob(['oi'], { type: 'text/plain' }), 'a.txt'); out.up = 'ok'; } catch (e) { out.up = e.code; }
    out.inv = TR.store.errorText({ code: 'invalid_argument', message: 'write not allowed at this level' });
    return out;
  });
  check('store.readOnly is true when user.can("data.write") is false', st.ro === true, st);
  check('a write rejects read_only at once, explained in pt-BR', st.write === 'read_only' && READ_ONLY.test(st.text), st);
  check('uploads are refused too (no orphan files)', st.up === 'read_only', st);
  check('errorText(invalid_argument) explains view-only access instead of "grande demais"', READ_ONLY.test(st.inv) && !/grande demais/.test(st.inv), st.inv);
  await page.waitForSelector('#tr-ro:not([hidden])');
  const banner = await page.locator('#tr-ro').innerText();
  check('a banner on top says the person can only view and how to fix it', READ_ONLY.test(banner) && /administrador/.test(banner), banner);
  const btnDisabled = await page.locator('.dt-auth-card button[type=submit]').isDisabled();
  const note = await page.locator('.dt-auth-card .dt-alert').innerText();
  check('setup: "Criar e entrar" is disabled with a plain explanation', btnDisabled && /só para ver/.test(note), { btnDisabled, note });
  await page.locator('.dt-auth-card button[type=submit]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  await shot(page, 'fix-readonly-setup');
  check('[read-only] no console errors', errors.length === 0, errors);
  await close();
}

async function readOnlyByRefusal(browser) {
  console.log('\n== PLAT-2/PLAT-9: user.can not told → a refused write switches to read-only, pt-BR message');
  const { page, errors, close } = await launch('mock', { browser, serve: true, mockOpts: { readOnly: true } });
  await waitView(page, 'setup');
  check('not told yet: not read-only', (await page.evaluate(() => TR.store.readOnly)) === false);
  await fillSetup(page);
  await page.click('.dt-auth-card button[type=submit]');
  await page.locator('.dt-auth-card .dt-alert:not([hidden])').waitFor({ timeout: 8000 });
  const msg = await page.locator('.dt-auth-card .dt-alert').innerText();
  check('setup by a Viewer: the error says "só tem acesso para ver", not "grande demais"', READ_ONLY.test(msg) && !/grande demais/.test(msg), msg);
  check('setup by a Viewer: no English platform text on screen', !ENGLISH.test(msg), msg);
  const ro = await page.evaluate(() => TR.store.readOnly);
  check('the refusal switched the store to read-only', ro === true);
  await page.waitForSelector('#tr-ro:not([hidden])');
  check('the read-only banner appears after the refusal', READ_ONLY.test(await page.locator('#tr-ro').innerText()));
  check('setup button stays disabled after the refusal', await page.locator('.dt-auth-card button[type=submit]').isDisabled());
  await shot(page, 'fix-readonly-refused');
  // PLAT-9 unit: platform errors are translated, the app's own field messages are kept
  const r = await page.evaluate(() => {
    const um = TR.store.userMessage;
    return {
      quota: um({ code: 'resource_exhausted', message: 'too many writes' }),
      unknown: um({ code: 'internal', message: 'Something broke in the host' }),
      js: um(new TypeError('x is undefined')),
      field: um({ code: 'field:password', message: 'A senha não confere.' }),
      rule: um({ code: 'last_admin', message: 'Sempre precisa existir pelo menos um administrador ativo.' }),
    };
  });
  check('userMessage: platform/JS errors become pt-BR sentences', /Muitas operações/.test(r.quota) && !ENGLISH.test(r.unknown) && !/Something|undefined/.test(r.unknown + r.js), r);
  check('userMessage: the app\'s own messages are kept', r.field === 'A senha não confere.' && /administrador ativo/.test(r.rule), r);
  check('[refused] no console errors', errors.length === 0, errors);
  await close();
}

async function loginPlatformError(browser) {
  console.log('\n== PLAT-9: login screen shows pt-BR for a platform error');
  const { page, errors, close } = await launch('mock', { browser, serve: true });
  await waitView(page, 'setup');
  await page.evaluate(() => TR.auth.setup({ company: 'Horizonte', name: 'Rebeca Souza', login: 'rebeca', password: 'cafe com leite' }));
  await waitView(page, 'areas', 15000);
  await page.evaluate(() => TR.auth.logout());
  await waitView(page, 'login');
  await page.fill('#li-login', 'rebeca');
  await page.fill('#li-pw', 'cafe com leite');
  // the next read (the team list of auth.login) fails with an English platform message
  await page.evaluate(() => window.__TR_DB_MOCK__.__failNext('get', 'resource_exhausted'));
  await page.click('.dt-auth-card button[type=submit]');
  await page.locator('.dt-auth-card .dt-alert:not([hidden])').waitFor({ timeout: 8000 });
  const msg = await page.locator('.dt-auth-card .dt-alert').innerText();
  check('login: platform error shown in pt-BR (no raw English e.message)', /Muitas operações/.test(msg) && !ENGLISH.test(msg), msg);
  check('[login] no console errors', errors.length === 0, errors);
  await close();
}

async function installCard(browser) {
  console.log('\n== PLAT-3: web viewer → "Instalar como app" on setup, login and first access');
  const { page, errors, close } = await launch('mock', { browser, serve: true,
    init: claudeStub(`{ desktop: { install: { state: async () => 'available', request: async () => { window.__installAsked = (window.__installAsked || 0) + 1; return 'installed'; } } } }`) });
  await waitView(page, 'setup');
  const card = page.locator('.dt-auth-install');
  await card.locator('button', { hasText: 'Instalar como app' }).waitFor({ timeout: 8000 });
  check('setup: the card says it is the browser and offers the install button', /no navegador/.test(await card.innerText()));
  const order = await page.evaluate(() => { const w = document.querySelector('.dt-auth'); const k = [...w.children].map((c) => c.className.split(' ')[0]); return k.indexOf('dt-auth-install') < k.indexOf('dt-auth-card'); });
  check('setup: the card sits under the logo, above the form', order);
  await shot(page, 'fix-web-setup');
  await card.locator('button', { hasText: 'Instalar como app' }).click();
  await page.waitForTimeout(200);
  check('the install button asks desktop.install.request()', (await page.evaluate(() => window.__installAsked)) === 1);
  // admin + one member with a provisional password, then the login screen
  await page.evaluate(async () => {
    await TR.auth.setup({ company: 'Horizonte', name: 'Rebeca Souza', login: 'rebeca', password: 'cafe com leite' });
    await TR.auth.team.add({ name: 'Marcos Dias', login: 'marcos', password: 'sol-1234-mar' });
  });
  await waitView(page, 'areas', 15000);
  await page.evaluate(() => TR.auth.logout());
  await waitView(page, 'login');
  await page.locator('.dt-auth-install button', { hasText: 'Instalar como app' }).waitFor({ timeout: 8000 });
  check('login: the install card is there too', true);
  await shot(page, 'fix-web-login');
  await page.fill('#li-login', 'marcos');
  await page.fill('#li-pw', 'sol-1234-mar');
  await page.click('.dt-auth-card button[type=submit]');
  await page.locator('#fa-pw').waitFor({ timeout: 8000 });
  check('first access: the install card is still on screen', await page.locator('.dt-auth-install button', { hasText: 'Instalar como app' }).isVisible());
  check('[web viewer] no console errors', errors.length === 0, errors);
  await close();
}

async function installedApp(browser) {
  console.log('\n== PLAT-3: installed app → no install card');
  const { page, errors, close } = await launch('mock', { browser, serve: true,
    init: claudeStub(`{ desktop: { fs: {}, childProcess: {}, os: { platform: async () => 'win32' } } }`) });
  await waitView(page, 'setup');
  await page.waitForFunction(() => TR.desk && TR.desk.available === true, null, { timeout: 8000 });
  await page.waitForTimeout(300);
  check('installed app: no "install the app" card on setup', (await page.locator('.dt-auth-install:not([hidden])').count()) === 0);
  check('[installed] no console errors', errors.length === 0, errors);
  await close();
}

async function sharedFiles(browser) {
  console.log('\n== PLAT-5: db mode without the assets capability → files in shared db docs');
  const A = await launch('mock', { browser, serve: true, assets: false });
  const up = await A.page.evaluate(async () => {
    const big = new Uint8Array(420 * 1024); for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 255; // 3 parts
    const png = await (await fetch('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=')).blob();
    const a = await TR.store.uploadAsset(new Blob([big], { type: 'application/pdf' }), 'POP.pdf');
    const b = await TR.store.uploadAsset(png, 'passo-1.png');
    await TR.store.set('tasks/t1', { title: 'Emitir CND', pop: { assetId: a.id }, steps: [{ shotAssetId: b.id }] });
    TR.store._forgetCache();
    const back = new Uint8Array(await (await TR.store.assetBlob(a.id)).arrayBuffer());
    let same = back.length === big.length; for (let i = 0; same && i < big.length; i++) same = back[i] === big[i];
    return { a: a.id, b: b.id, same, dump: window.__TR_DB_MOCK__.__dump(), url: String(await TR.store.assetUrl(b.id)).slice(0, 5) };
  });
  check('ids are shared (dbb:), never "local:" in a shared task', up.a.startsWith('dbb:') && up.b.startsWith('dbb:'), up.a + ' ' + up.b);
  check('big file split in parts under the 256 KiB doc limit and read back intact', up.same && Object.keys(up.dump).filter((p) => p.startsWith('blobs/')).length >= 4, Object.keys(up.dump));
  check('assetUrl works for a dbb: id', up.url === 'blob:', up.url);
  // "another computer": a fresh context (empty IndexedDB) with the same db contents
  const B = await launch('mock', { browser, serve: true, assets: false });
  const other = await B.page.evaluate(async ({ dump, a, b }) => {
    window.__TR_DB_MOCK__.__load(dump);
    const t = await TR.store.get('tasks/t1');
    const pdf = await TR.store.assetBlob(t.pop.assetId);
    const png = await TR.store.assetBlob(t.steps[0].shotAssetId);
    const del = await TR.store.deleteAsset(a);
    const left = Object.keys(window.__TR_DB_MOCK__.__dump()).filter((p) => p.startsWith('blobs/') && p.includes(a.slice(4)));
    return { pdf: [pdf.size, pdf.type], png: [png.size, png.type], del, left, b };
  }, up);
  check('another computer opens the shared files (no not_found)', other.pdf[0] === 420 * 1024 && other.pdf[1] === 'application/pdf' && other.png[1] === 'image/png', other);
  check('deleteAsset removes every part', other.del === true && other.left.length === 0, other);
  check('[files] no console errors', A.errors.length === 0 && B.errors.length === 0, [A.errors, B.errors]);
  await A.close(); await B.close();
}

(async () => {
  const browser = await chromium.launch();
  await readOnlyByCan(browser);
  await readOnlyByRefusal(browser);
  await loginPlatformError(browser);
  await installCard(browser);
  await installedApp(browser);
  await sharedFiles(browser);
  await browser.close();
  process.exit(summary() ? 1 : 0);
})();
