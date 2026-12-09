// Task REC engine — protocol helpers: JSON Lines output, events, errors, logging and secret redaction.
// ABSOLUTE RULE: no secret value may ever leave this process through stdout or stderr. Every outgoing
// line passes through scrub(), which replaces any value registered with addSecret() (and its URL/form
// encodings) by "••••". Callers must still never put secrets in results; this is defence in depth.

const MASK = '••••';
const secrets = new Set();

/** Registers a secret value so it is masked in every response, event and log line. */
export function addSecret(v) {
  if (typeof v !== 'string') return;
  const s = v.trim() ? v : '';
  if (s.length < 4) return; // too short to scrub safely (would mangle normal text); never logged anyway
  for (const x of [s, encodeURIComponent(s), encodeURIComponent(s).replace(/%20/g, '+'), JSON.stringify(s).slice(1, -1)]) {
    if (x && x.length >= 4) secrets.add(x);
  }
}
export function secretCount() { return secrets.size; }

// How many times the safety net had to mask something (should stay 0: callers never emit secrets).
const hits = { out: 0, log: 0 };
export function redactionStats() { return { secrets: secrets.size, outputMasked: hits.out, logMasked: hits.log }; }

export function scrubStr(s, channel = 'out') {
  if (typeof s !== 'string' || !secrets.size || !s) return s;
  for (const x of secrets) if (s.includes(x)) { s = s.split(x).join(MASK); hits[channel === 'log' ? 'log' : 'out']++; }
  return s;
}

// Binary payload fields (base64 images/PDFs) are not scanned: a plaintext secret cannot appear there
// in readable form, and scanning megabytes of base64 for every frame would be wasteful.
const BINARY = new Set(['jpeg', 'png', 'data', 'base64', 'pdfBase64']);
function scrubDeep(v, depth = 0) {
  if (depth > 40) return v;
  if (typeof v === 'string') return scrubStr(v);
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, depth + 1));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = BINARY.has(k) && typeof x === 'string' ? x : scrubDeep(x, depth + 1);
    return o;
  }
  return v;
}

let out = (line) => process.stdout.write(line);
/** For tests of this module only. */
export function _setWriter(fn) { out = fn; }

export function send(obj) {
  let line;
  try { line = JSON.stringify(secrets.size ? scrubDeep(obj) : obj); } catch (e) {
    line = JSON.stringify({ id: obj && obj.id, ok: false, error: { code: 'INTERNAL', message: 'Resposta não pôde ser enviada.' } });
  }
  // Pure ASCII lines: a host that decodes each pipe chunk on its own can never split a UTF-8 character
  // (desk request §1). Non-ASCII only occurs inside JSON strings, so \uXXXX keeps the line valid JSON.
  out(line.replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n');
}

export function emit(event, data) { send({ event, data: data || {} }); }

let debug = !!process.env.TR_ENGINE_DEBUG;
export function log(level, ...parts) {
  if (level === 'debug' && !debug) return;
  const msg = parts.map((p) => (p instanceof Error ? (p.stack || p.message) : typeof p === 'string' ? p : safeJson(p))).join(' ');
  process.stderr.write(scrubStr(`[engine ${new Date().toISOString()} ${level}] ${msg}`, 'log') + '\n');
}
function safeJson(v) { try { return JSON.stringify(v); } catch { return String(v); } }

/** An error with a stable code and a pt-BR message that the app may show to the person. */
export class EngineError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.code = code;
    if (extra) this.extra = extra;
  }
}
export const err = (code, message, extra) => new EngineError(code, message, extra);

/** Converts anything thrown into the protocol error object {code, message, ...extra}. */
export function toProtoError(e) {
  if (e instanceof EngineError) return { code: e.code, message: scrubStr(e.message), ...(e.extra || {}) };
  const raw = String((e && e.message) || e || 'erro');
  const first = scrubStr(raw.split('\n')[0]).slice(0, 240);
  if (/Timeout \d+ms exceeded|timed out|TimeoutError/i.test(raw)) return { code: 'TIMEOUT', message: 'Demorou demais e eu parei de esperar.', detail: first };
  if (/Target page, context or browser has been closed|Browser has been closed|Target closed/i.test(raw)) return { code: 'CLOSED', message: 'O navegador foi fechado.', detail: first };
  if (/net::ERR_BAD_SSL_CLIENT_AUTH_CERT|client certificate/i.test(raw)) return { code: 'CERT_ERROR', message: 'O site não aceitou o certificado digital.', detail: first };
  if (/net::ERR_/i.test(raw)) return { code: 'NAV_ERROR', message: 'Não consegui abrir esse endereço. Confira a internet e o endereço do site.', detail: first };
  return { code: 'INTERNAL', message: 'Algo deu errado no motor do Task REC.', detail: first };
}
