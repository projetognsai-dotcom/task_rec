/* In-memory mock of the `assets` capability for data-node tests (browser).
 * Installs window.__TR_ASSETS_MOCK__ (TR.store uses it when present). Rejects types outside the
 * platform's accepted set, like the real capability, so the b64 wrapping path is exercised. */
(function () {
  const ACCEPTED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'video/mp4', 'video/webm', 'application/pdf',
    'font/woff2', 'font/woff', 'font/ttf', 'font/otf', 'text/csv', 'text/markdown', 'application/json', 'text/plain', 'text/css', 'text/javascript'];
  const items = new Map();
  const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  window.__TR_ASSETS_MOCK__ = {
    async upload(blob, opts = {}) {
      if (!(blob instanceof Blob) || !blob.size) throw { code: 'invalid_request', message: 'empty' };
      const type = opts.type || blob.type;
      if (!ACCEPTED.includes(type)) throw { code: 'unsupported_type', message: type };
      if (blob.size > 20 * 1024 * 1024) throw { code: 'too_large', message: 'big' };
      const id = hex();
      const stored = new Blob([await blob.arrayBuffer()], { type });
      const url = URL.createObjectURL(stored);
      items.set(id, { id, url, contentType: type, sizeBytes: stored.size, createdAt: new Date().toISOString() });
      return { id, url, sizeBytes: stored.size, contentType: type };
    },
    async list() { return { assets: [...items.values()], usage: { files: items.size, bytes: [...items.values()].reduce((a, b) => a + b.sizeBytes, 0), maxFiles: 1000, maxBytes: 1e9 } }; },
    async delete(ref) { const had = items.delete(ref); return { deleted: had }; },
    __items: items,
  };
})();
