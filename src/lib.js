/* Server-side helpers: responses, errors, crypto. */
import '../public/shared.js';
export const KK = globalThis.KK;

export const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});

/* Durable Object methods return errors as values so the HTTP status survives the RPC boundary */
export const fail = (status, error, code) => ({ __fail: true, status, error, ...(code ? { code } : {}) });
export const isFail = r => !!(r && r.__fail);
export const reply = (r, okStatus = 200) => isFail(r) ? json({ error: r.error, ...(r.code ? { code: r.code } : {}) }, r.status) : json(r, okStatus);

const enc = new TextEncoder();
export const toHex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
const fromHex = hex => new Uint8Array((hex.match(/../g) || []).map(h => parseInt(h, 16)));
export const randomHex = (n = 16) => toHex(crypto.getRandomValues(new Uint8Array(n)));
export const sha256 = async s => toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));

/* PBKDF2-SHA256, 100 000 iterationer (maxvärdet i Cloudflare Workers) */
export async function hashPassword(password, saltHex) {
  const salt = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return { salt: toHex(salt), hash: toHex(new Uint8Array(bits)) };
}

export function safeEqual(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export const validEmail = e => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(String(e || ''));
export const PASSWORD_MIN = 10;
export const ROLES = ['central', 'site', 'staff'];
export const ROLE_NAMES = { central: 'Central administratör', site: 'Anläggningsadministratör', staff: 'Personal' };

/* Behörighet */
export const canStaff = (u, site) => !!u && (u.role === 'central' || (u.sites || []).includes(site));
export const canSiteAdmin = (u, site) => !!u && (u.role === 'central' || (u.role === 'site' && (u.sites || []).includes(site)));
export const isCentral = u => !!u && u.role === 'central';

/* ---------- Lagring inom EU ----------
   Alla Durable Objects skapas i EU-jurisdiktionen, så att köer, konton och personuppgifter
   bara körs och lagras i Cloudflares datacenter inom EU. Data som skapades innan
   (utan jurisdiktion) flyttas över automatiskt första gången objektet används,
   och den gamla kopian raderas. */
const migrated = new WeakMap();
/* Lokalt (wrangler dev) finns inga jurisdiktioner: där efterliknas EU-namnrymden med ett namnprefix,
   så att flytten går att testa. I Cloudflare används alltid den riktiga EU-jurisdiktionen. */
function euNamespace(ns) {
  try { return ns.jurisdiction('eu'); }
  catch (e) {
    if (!/not implemented in workerd/i.test(String(e && e.message))) throw e;
    return { idFromName: n => ns.idFromName('eu:' + n), get: id => ns.get(id) };
  }
}
export async function euStub(ns, name) {
  const eu = euNamespace(ns), stub = eu.get(eu.idFromName(name));
  const done = migrated.get(ns) || migrated.set(ns, new Set()).get(ns);
  if (!done.has(name)) { await stub.migrateFrom(name); done.add(name); }
  return stub;
}

/* Körs inuti EU-objektet. ns är samma namnrymd utan jurisdiktion, där den gamla kopian ligger. */
export function migrateFrom(obj, ns, name, afterImport) {
  return obj.ctx.blockConcurrencyWhile(async () => {
    const s = obj.ctx.storage;
    if (await s.get('__eu')) return false;
    const legacyId = ns.idFromName(String(name));
    if (legacyId.equals(obj.ctx.id)) return false;
    const old = ns.get(legacyId);
    const entries = await old.exportAll();
    if (!entries.length) return false;
    if ((await s.list({ limit: 1 })).size) return false; /* EU-objektet har redan data: rör inget */
    for (let i = 0; i < entries.length; i += 100) await s.put(Object.fromEntries(entries.slice(i, i + 100)));
    await s.put('__eu', true);
    if (afterImport) await afterImport();
    await old.wipe();
    return true;
  });
}
