/* Site: en Durable Object per anläggning. Håller dagens kö, anläggningens inställningar
   och realtidsanslutningarna till terminal, väntrumsskärm, personal och kunders mobiler. */
import { DurableObject } from 'cloudflare:workers';
import { KK, fail, randomHex, sha256, migrateFrom, euStub } from './lib.js';

const OPEN = ['waiting', 'called', 'serving'];
const MAINTENANCE_EVERY = 6 * 3600e3;
const RATE_WINDOW = 5 * 60e3;
/* Gränser: per terminal, per medarbetare och totalt per dag, så att ingen kan fylla kön eller göra systemet trögt */
const RATE_PER_TERMINAL = 40, RATE_PER_STAFF = 60, MAX_TICKETS_PER_DAY = 600, MAX_TERMINALS = 50;
const STAFF_RECHECK = 10 * 60e3;   /* personalens anslutning kontrolleras mot inloggningen minst var tionde minut */
const DEMO_NAMES = ['Anna Svensson', 'Johan Lind', 'Fatima Rahimi', 'Erik Nilsson', 'Maria Holm', 'Ali Karimi', 'Sara Ek'];
const DEMO_PLAN = [['kvdbil', 'hamta'], ['autoexperten', 'inlamning'], ['kvdbil', 'provkor'], ['carglass', 'inlamning'], ['kvdbil', 'lamna'], ['autoexperten', 'upphamtning'], ['kvdbil', 'ovrigt']];

export class Site extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.s = ctx.storage;
    this.day = null;
    this.tickets = new Map();
    this.hits = [];
    this.terminals = new Map();
    ctx.blockConcurrencyWhile(() => this.load());
  }

  /* Flytt av äldre data till EU-lagring, se lib.js */
  migrateFrom(name) { return migrateFrom(this, this.env.SITE, name, () => this.load()); }
  async exportAll() { return [...(await this.s.list()).entries()]; }
  async wipe() {
    for (const ws of this.ctx.getWebSockets()) { try { ws.close(1012, 'Flyttad'); } catch {} }
    await this.s.deleteAlarm(); await this.s.deleteAll();
    this.meta = null; this.tickets = new Map();
    return { ok: true };
  }

  async load() {
    [this.meta, this.local, this.central] = await Promise.all(['meta', 'local', 'central'].map(k => this.s.get(k)));
    this.day = null;
    this.terminals = new Map();
    for (const t of (await this.s.list({ prefix: 'term:' })).values()) this.terminals.set(t.hash, t);
    await this.loadDay();
    if (this.meta && !(await this.s.getAlarm())) await this.s.setAlarm(Date.now() + 60e3);
  }

  /* Byter till en ny dag vid midnatt (svensk tid) */
  async loadDay() {
    const day = KK.dayStr();
    if (day === this.day) return;
    this.day = day;
    this.tickets = new Map();
    for (const t of (await this.s.list({ prefix: `t:${day}:` })).values()) this.tickets.set(t.id, t);
  }

  async guard() {
    await this.loadDay();
    return this.meta ? null : fail(404, 'Anläggningen finns inte.');
  }

  get config() { return KK.mergeConfig(this.central, this.local); }

  /* ---------- Uppsättning (anropas från Hub) ---------- */
  async init(meta, local, central) {
    if (this.meta) return fail(409, 'Anläggningen finns redan.');
    this.meta = meta;
    this.central = KK.sanitizeCentral(central);
    this.local = KK.sanitizeLocal(local, this.central);
    await this.s.put({ meta: this.meta, central: this.central, local: this.local });
    await this.s.setAlarm(Date.now() + MAINTENANCE_EVERY);
    return { ok: true };
  }

  async setMeta(meta) { this.meta = meta; await this.s.put('meta', meta); this.broadcast(); return { ok: true }; }

  async setCentral(central) {
    if (!this.meta) return fail(404, 'Anläggningen finns inte.');
    this.central = KK.sanitizeCentral(central);
    this.local = KK.sanitizeLocal(this.local, this.central);   // nya tjänster blir påslagna, borttagna försvinner
    await this.s.put({ central: this.central, local: this.local });
    this.broadcast();
    return { ok: true };
  }

  async getLocal() { return this.local || KK.DEFAULT_LOCAL; }

  async putLocal(local) {
    const g = await this.guard(); if (g) return g;
    const l = KK.sanitizeLocal(local, this.central);
    if (!l.desks.length) return fail(400, 'Det måste finnas minst en disk.');
    this.local = l;
    await this.s.put('local', l);
    this.broadcast();
    return { ok: true, local: l };
  }

  async publicInfo() {
    const g = await this.guard(); if (g) return g;
    return { site: this.meta, config: this.config };
  }

  /* ---------- Ärenden ---------- */
  key(t) { return `t:${t.day}:${t.id}`; }

  async save(t) { this.tickets.set(t.id, t); await this.s.put(this.key(t), t); }

  /* Det som terminal, skärm och kundens mobil får se: kortnamn, inga telefonnummer eller regnummer */
  pub(t) {
    return { id: t.id, seq: t.seq, brand: t.brand, purpose: t.purpose, name: KK.shortName(t.name, this.central && this.central.nameFormat),
      status: t.status, desk: t.desk || '', createdAt: t.createdAt, calledAt: t.calledAt || 0, servedAt: t.servedAt || 0,
      doneAt: t.doneAt || 0, callCount: t.callCount || 0 };
  }

  staffView(t) { const { fid, ...rest } = t; return rest; }

  waitingIn(brand) { return [...this.tickets.values()].filter(t => t.status === 'waiting' && (!brand || t.brand === brand)).sort((a, b) => a.createdAt - b.createdAt); }

  aheadOf(t) { return this.waitingIn(t.brand).filter(x => x.createdAt < t.createdAt).length; }

  /* Underlag för väntetidsberäkning per företag */
  stats() {
    const out = {}, all = [...this.tickets.values()];
    for (const b of this.config.brands) {
      const mine = all.filter(t => t.brand === b.id);
      const done = mine.filter(t => t.status === 'done' && t.doneAt && (t.servedAt || t.calledAt));
      const avg = done.length < 2 ? 6 : Math.min(30, Math.max(2, done.reduce((s, t) => s + (t.doneAt - (t.servedAt || t.calledAt)), 0) / done.length / 60000));
      const desks = new Set(mine.filter(t => t.status === 'called' || t.status === 'serving').map(t => t.desk)).size || 1;
      out[b.id] = { waiting: mine.filter(t => t.status === 'waiting').length, done: done.length, avg, desks,
        longest: mine.filter(t => t.status === 'waiting').reduce((m, t) => Math.max(m, Date.now() - t.createdAt), 0) };
    }
    return out;
  }

  rateOk(who, max) {
    const now = Date.now();
    this.hits = this.hits.filter(h => now - h.at < RATE_WINDOW);
    if (this.hits.filter(h => h.who === who).length >= max) return false;
    this.hits.push({ who, at: now });
    return true;
  }

  dayFull() { return this.tickets.size >= MAX_TICKETS_PER_DAY; }

  /* ---------- Terminaler: varje incheckningsskärm har en egen nyckel ---------- */
  terminalList() {
    return [...this.terminals.values()].map(({ hash, ...t }) => t).sort((a, b) => a.createdAt - b.createdAt);
  }

  async createTerminal(label, user) {
    const g = await this.guard(); if (g) return g;
    if (this.terminals.size >= MAX_TERMINALS) return fail(409, 'Anläggningen har redan max antal terminaler. Ta bort en gammal först.');
    label = String(label || '').trim().slice(0, 40) || 'Terminal';
    const key = randomHex(32), hash = await sha256(key);
    const t = { id: randomHex(6), label, hash, createdAt: Date.now(), createdBy: user.id, lastUsed: 0 };
    this.terminals.set(hash, t);
    await this.s.put('term:' + t.id, t);
    return { key, terminal: { id: t.id, label } };
  }

  async removeTerminal(id) {
    const t = [...this.terminals.values()].find(x => x.id === id);
    if (!t) return fail(404, 'Terminalen finns inte.');
    this.terminals.delete(t.hash);
    await this.s.delete('term:' + t.id);
    return { ok: true };
  }

  async terminalFor(key) {
    if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) return null;
    const t = this.terminals.get(await sha256(key));
    if (t && Date.now() - (t.lastUsed || 0) > 3600e3) { t.lastUsed = Date.now(); await this.s.put('term:' + t.id, t); }
    return t || null;
  }

  async newTicket(fields) {
    const seqKey = `seq:${this.day}:${fields.brand}`, seq = ((await this.s.get(seqKey)) || 0) + 1;
    await this.s.put(seqKey, seq);
    const t = { id: randomHex(6), fid: randomHex(16), day: this.day, seq, status: 'waiting', desk: '', callCount: 0,
      createdAt: Date.now(), name: '', phone: '', regnr: '', ...fields };
    await this.save(t);
    return t;
  }

  validEntry(d, { phoneRequired }) {
    const cfg = this.config, b = cfg.brands.find(x => x.id === d.brand && x.enabled);
    const p = b && b.purposes.find(x => x.id === d.purpose && x.enabled);
    if (!b || !p) return fail(400, 'Välj ett ärende.');
    const name = String(d.name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (name.length < 2) return fail(400, 'Skriv ditt namn så vi kan ropa dig.');
    const phone = String(d.phone || '');
    if ((phoneRequired || phone) && !/^\d{10,15}$/.test(phone)) return fail(400, 'Kontrollera mobilnumret, till exempel 070-123 45 67.');
    const regnr = String(d.regnr || '').toUpperCase().replace(/[^A-ZÅÄÖ0-9]/g, '').slice(0, 7);
    return { brand: b.id, purpose: p.id, name, phone, regnr };
  }

  async checkin(d = {}, terminalKey = '') {
    const g = await this.guard(); if (g) return g;
    const term = await this.terminalFor(terminalKey);
    if (!term) return fail(401, 'Den här terminalen är inte aktiverad. Be en administratör aktivera den.', 'terminal');
    if (!this.rateOk('t:' + term.id, RATE_PER_TERMINAL)) return fail(429, 'Många incheckningar just nu. Vänta en minut och försök igen.');
    if (this.dayFull()) return fail(429, 'Kön är full för i dag. Gå fram till disken så hjälper vi dig.');
    const e = this.validEntry(d, { phoneRequired: true }); if (e.__fail) return e;
    const t = await this.newTicket({ ...e, source: 'terminal', terminal: term.id });
    this.broadcast();
    return { ticket: { ...this.pub(t), fid: t.fid }, ahead: this.aheadOf(t) };
  }

  async staffAdd(d = {}, user) {
    const g = await this.guard(); if (g) return g;
    if (!this.rateOk('u:' + user.id, RATE_PER_STAFF)) return fail(429, 'Du har lagt till många kunder på kort tid. Vänta en stund.');
    if (this.dayFull()) return fail(429, 'Kön är full för i dag.');
    const e = this.validEntry(d, { phoneRequired: false }); if (e.__fail) return e;
    const t = await this.newTicket({ ...e, source: 'staff', addedBy: user.id });
    this.broadcast();
    return { ok: true, ticket: this.staffView(t) };
  }

  /* Alla statusbyten kontrolleras här, så att två medarbetare inte kan ropa samma kund */
  async action(id, name, d = {}, user) {
    const g = await this.guard(); if (g) return g;
    const t = this.tickets.get(id);
    if (!t) return fail(404, 'Ärendet finns inte längre.');
    const now = Date.now(), cfg = this.config, deskOk = x => cfg.desks.some(k => k.id === x);
    const from = (...st) => st.includes(t.status) ? null : fail(409, 'Ärendet har redan ändrats av någon annan. Listan är uppdaterad.');
    let err = null;
    switch (name) {
      case 'call':
        if ((err = from('waiting'))) return err;
        if (!deskOk(d.desk)) return fail(400, 'Välj din station först.');
        Object.assign(t, { status: 'called', desk: d.desk, calledAt: now, callCount: (t.callCount || 0) + 1, calledBy: user.id });
        break;
      case 'recall':
        if ((err = from('called'))) return err;
        Object.assign(t, { desk: deskOk(d.desk) ? d.desk : t.desk, calledAt: now, callCount: (t.callCount || 0) + 1, calledBy: user.id });
        break;
      case 'serve':
        if ((err = from('called'))) return err;
        Object.assign(t, { status: 'serving', servedAt: now });
        break;
      case 'done':
        if ((err = from('called', 'serving'))) return err;
        Object.assign(t, { status: 'done', doneAt: now, phone: '' });   // mobilnumret raderas när besöket är klart
        break;
      case 'noshow':
        if ((err = from('called'))) return err;
        Object.assign(t, { status: 'noshow', doneAt: now });             // numret raderas i nattens gallring
        break;
      case 'requeue':
        if ((err = from('noshow'))) return err;
        Object.assign(t, { status: 'waiting', desk: '' });                // behåller sin ursprungliga plats
        break;
      case 'transfer': {
        if ((err = from('waiting', 'called', 'noshow'))) return err;
        const b = cfg.brands.find(x => x.id === d.brand && x.enabled), p = b && b.purposes.find(x => x.id === d.purpose && x.enabled);
        if (!p) return fail(400, 'Välj ett giltigt ärende att flytta till.');
        Object.assign(t, { brand: b.id, purpose: p.id, status: 'waiting', desk: '' });
        break;
      }
      case 'delete':
        this.tickets.delete(t.id);
        await this.s.delete(this.key(t));
        this.broadcast();
        return { ok: true };
      default:
        return fail(400, 'Okänd åtgärd.');
    }
    await this.save(t);
    this.broadcast();
    return { ok: true, ticket: this.staffView(t) };
  }

  async callNext(desk, brands, user) {
    const g = await this.guard(); if (g) return g;
    const want = new Set(Array.isArray(brands) ? brands : []);
    const next = this.waitingIn().find(t => want.has(t.brand));
    if (!next) return fail(404, 'Ingen väntar i dina köer just nu.');
    return this.action(next.id, 'call', { desk }, user);
  }

  async demo(user) {
    const g = await this.guard(); if (g) return g;
    const cfg = this.config, now = Date.now();
    for (let i = 0; i < DEMO_NAMES.length; i++) {
      const [bId, pId] = DEMO_PLAN[i], b = cfg.brands.find(x => x.id === bId) || cfg.brands[0];
      if (!b) break;
      const p = b.purposes.find(x => x.id === pId) || b.purposes[0];
      const t = await this.newTicket({ brand: b.id, purpose: p.id, name: DEMO_NAMES[i], regnr: i % 2 ? '' : ['ABC123', 'MLK42X', 'GHT771', 'RPO55B'][i / 2 | 0],
        source: 'terminal', demo: true, createdAt: now - (DEMO_NAMES.length - i) * 3 * 60000 });
      if (i === 0 && cfg.desks[0]) { Object.assign(t, { status: 'called', desk: (cfg.desks.find(x => x.id === p.desk) || cfg.desks[0]).id, calledAt: now - 60000, callCount: 1 }); await this.save(t); }
    }
    this.broadcast();
    return { ok: true, added: DEMO_NAMES.length };
  }

  async clear() {
    const g = await this.guard(); if (g) return g;
    const n = this.tickets.size, keys = [...this.tickets.values()].map(t => this.key(t));
    for (let i = 0; i < keys.length; i += 128) await this.s.delete(keys.slice(i, i + 128));
    this.tickets.clear();
    this.broadcast();
    return { ok: true, removed: n };
  }

  /* ---------- Realtid via WebSocket (vilande mellan meddelanden, så det kostar nästan inget) ---------- */
  async fetch(req) {
    await this.loadDay();
    if (!this.meta) return new Response('Anläggningen finns inte', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Förväntade WebSocket', { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const a = { mode: 'public' };
    server.serializeAttachment(a);
    server.send(JSON.stringify(this.snapshot(a)));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, msg) {
    await this.loadDay();
    let m; try { m = JSON.parse(msg); } catch { return; }
    if (m.type === 'ping') return ws.send('{"type":"pong"}');
    /* Kundens mobil: följkoden skickas i ett meddelande, inte i adressen, så att den inte hamnar i loggar */
    if (m.type === 'follow') {
      const fid = /^[0-9a-f]{32}$/.test(String(m.fid || '')) ? m.fid : '';
      const a = { mode: fid ? 'follow' : 'public', fid };
      ws.serializeAttachment(a);
      return ws.send(JSON.stringify(this.snapshot(a)));
    }
    if (m.type === 'auth') {
      const token = typeof m.token === 'string' ? m.token.slice(0, 128) : '';
      const user = token && await (await euStub(this.env.HUB, 'hub')).verify(token);
      if (user && (user.role === 'central' || (user.sites || []).includes(this.meta.id))) {
        ws.serializeAttachment({ mode: 'staff', uid: user.id, sk: await sha256(token), chk: Date.now() });
        ws.send(JSON.stringify({ type: 'auth', ok: true }));
        ws.send(JSON.stringify(this.snapshot({ mode: 'staff' })));
      } else ws.send(JSON.stringify({ type: 'auth', ok: false }));
    }
  }

  /* Anropas från Hub när ett konto loggas ut, stängs av, tas bort eller får ändrad behörighet */
  async revoke({ uid, keys } = {}) {
    let n = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() || {};
      if (a.mode !== 'staff' || a.uid !== uid || (Array.isArray(keys) && !keys.includes(a.sk))) continue;
      this.endStaff(ws); n++;
    }
    return { ok: true, closed: n };
  }

  endStaff(ws) {
    ws.serializeAttachment({ mode: 'public' });
    try { ws.send(JSON.stringify({ type: 'revoked' })); ws.close(4001, 'Utloggad'); } catch {}
  }

  /* Säkerhetsnät: personalens anslutningar kontrolleras mot inloggningen med jämna mellanrum */
  async recheckStaff() {
    const stale = this.ctx.getWebSockets().filter(ws => { const a = ws.deserializeAttachment() || {}; return a.mode === 'staff' && Date.now() - (a.chk || 0) > STAFF_RECHECK; });
    if (!stale.length) return;
    const hub = await euStub(this.env.HUB, 'hub');
    await Promise.all(stale.map(async ws => {
      const a = ws.deserializeAttachment() || {};
      const user = a.sk ? await hub.verifyKey(a.sk) : null;
      if (user && user.id === a.uid && (user.role === 'central' || (user.sites || []).includes(this.meta.id))) ws.serializeAttachment({ ...a, chk: Date.now() });
      else this.endStaff(ws);
    }));
  }

  async webSocketClose(ws, code) { try { ws.close(code, 'closing'); } catch {} }

  snapshot(a) {
    const base = { type: 'snapshot', mode: a.mode, site: this.meta, config: this.config, stats: this.stats(), day: this.day, now: Date.now() };
    const all = [...this.tickets.values()];
    if (a.mode === 'staff') return { ...base, tickets: all.map(t => this.staffView(t)) };
    if (a.mode === 'follow') {
      const t = a.fid && all.find(x => x.fid === a.fid);
      return { ...base, ticket: t ? this.pub(t) : null, ahead: t && t.status === 'waiting' ? this.aheadOf(t) : 0 };
    }
    return { ...base, called: all.filter(t => t.status === 'called').sort((x, y) => y.calledAt - x.calledAt).slice(0, 8).map(t => this.pub(t)) };
  }

  broadcast() { this.sendAll().catch(e => console.error('Utskick misslyckades', e && e.message)); }

  async sendAll() {
    await this.recheckStaff();
    const cache = {};
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() || { mode: 'public' };
      const k = a.mode === 'follow' ? 'f:' + a.fid : a.mode;
      try { ws.send(cache[k] || (cache[k] = JSON.stringify(this.snapshot(a)))); } catch {}
    }
  }

  /* ---------- Gallring enligt GDPR, var sjätte timme ---------- */
  async alarm() {
    await this.loadDay();
    if (!this.meta) return;
    const cutoff = KK.dayStr(Date.now() - ((this.central && this.central.retentionDays) || 30) * 864e5);
    let after;
    for (;;) {   /* i omgångar, så att gallringen klarar stora mängder */
      const page = await this.s.list({ prefix: 't:', limit: 500, ...(after ? { startAfter: after } : {}) });
      if (!page.size) break;
      for (const [k, t] of page) {
        after = k;
        if (t.day < cutoff) { await this.s.delete(k); continue; }
        if (t.day < this.day && (t.phone || OPEN.includes(t.status))) {
          t.phone = '';
          if (OPEN.includes(t.status)) t.status = 'expired';
          await this.s.put(k, t);
        }
      }
      if (page.size < 500) break;
    }
    await this.recheckStaff();
    for (const k of (await this.s.list({ prefix: 'seq:' })).keys()) if (k.split(':')[1] < this.day) await this.s.delete(k);
    await this.s.setAlarm(Date.now() + MAINTENANCE_EVERY);
  }
}
