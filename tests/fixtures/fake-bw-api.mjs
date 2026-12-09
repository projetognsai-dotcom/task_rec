// Fake Bitwarden server for the organization Public API (self-hosted layout: /identity and /api on one
// host). Implements what the Task REC engine uses:
//   POST /identity/connect/token   (grant_type=client_credentials, scope=api.organization)
//   GET  /api/public/members       GET/PUT /api/public/members/{id}   POST /api/public/members (invite)
// Usage: import { start } from './fake-bw-api.mjs'; const api = await start(); api.url, api.state, api.close()
import http from 'node:http';
import crypto from 'node:crypto';

export const ORG_KEY = { clientId: 'organization.org-1', clientSecret: 'org-secret-999' };

export async function start({ port = 0, host = '127.0.0.1' } = {}) {
  const state = {
    tokens: new Set(),
    requests: [],
    members: [
      { id: 'mem-1', userId: 'user-1', name: 'Admin', email: 'admin@contabilidade.exemplo', type: 0, status: 2, externalId: null, collections: [] },
      { id: 'mem-2', userId: 'user-2', name: 'Ana', email: 'ana@contabilidade.exemplo', type: 2, status: 2, externalId: null, collections: [{ id: 'col-1', readOnly: false, hidePasswords: false, manage: false }] },
    ],
  };
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const auth = String(req.headers.authorization || '');
      const authed = auth.startsWith('Bearer ') && state.tokens.has(auth.slice(7));
      state.requests.push({ method: req.method, path: url.pathname, authed, body: body && req.headers['content-type']?.includes('json') ? JSON.parse(body) : null });
      if (req.method === 'POST' && url.pathname === '/identity/connect/token') {
        const f = new URLSearchParams(body);
        if (f.get('grant_type') !== 'client_credentials' || f.get('scope') !== 'api.organization') return json(res, 400, { error: 'invalid_scope' });
        if (f.get('client_id') !== ORG_KEY.clientId || f.get('client_secret') !== ORG_KEY.clientSecret) return json(res, 400, { error: 'invalid_client' });
        const tok = 'tok-' + crypto.randomBytes(12).toString('hex');
        state.tokens.add(tok);
        return json(res, 200, { access_token: tok, expires_in: 3600, token_type: 'Bearer', scope: 'api.organization' });
      }
      if (!url.pathname.startsWith('/api/public/')) return json(res, 404, { message: 'Not found' });
      if (!authed) return json(res, 401, { message: 'Unauthorized' });
      const m = url.pathname.match(/^\/api\/public\/members(?:\/([^/]+))?$/);
      if (!m) return json(res, 404, { message: 'Not found' });
      const id = m[1] && decodeURIComponent(m[1]);
      if (!id && req.method === 'GET') return json(res, 200, { object: 'list', data: state.members.map((x) => ({ object: 'member', ...x })), continuationToken: null });
      if (!id && req.method === 'POST') {
        const b = JSON.parse(body || '{}');
        if (!b.email) return json(res, 400, { message: 'The Email field is required.' });
        if (state.members.some((x) => x.email === b.email)) return json(res, 400, { message: 'This user has already been invited.' });
        const mem = { id: 'mem-' + (state.members.length + 1), userId: null, name: null, email: b.email, type: b.type, status: 0, externalId: b.externalId ?? null, collections: b.collections || [] };
        state.members.push(mem);
        return json(res, 200, { object: 'member', ...mem });
      }
      const mem = state.members.find((x) => x.id === id);
      if (!mem) return json(res, 404, { message: 'Member not found.' });
      if (req.method === 'GET') return json(res, 200, { object: 'member', ...mem });
      if (req.method === 'PUT') {
        const b = JSON.parse(body || '{}');
        if (b.type == null) return json(res, 400, { message: 'The Type field is required.' });
        Object.assign(mem, { type: b.type, externalId: b.externalId ?? null, collections: b.collections || [] });
        return json(res, 200, { object: 'member', ...mem });
      }
      return json(res, 405, { message: 'Method not allowed' });
    });
  });
  await new Promise((r) => server.listen(port, host, r));
  const url = `http://${host}:${server.address().port}`;
  return { url, port: server.address().port, state, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }) };
}
