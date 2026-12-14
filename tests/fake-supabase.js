'use strict';
// Finto Supabase per i test: Auth, PostgREST (schema quaderno) e Storage in memoria.
const http = require('node:http');
const crypto = require('node:crypto');

function start(opts) {
  const users = ((opts && opts.users) || []).map(u => ({ id: crypto.randomUUID(), email: u.email, password: u.password }));
  const key = 'fake-anon-key-' + crypto.randomBytes(6).toString('hex');
  const state = { users, notes: {}, notebooks: {}, objects: {}, tokens: {}, refresh: {}, signed: {} };
  let dupStyle = '409';
  let expStyle = '401';
  let refreshFail = 0; // stato HTTP con cui fallisce il rinnovo (0 = funziona)
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  const tick = () => new Date(clock += 7).toISOString(); // strettamente crescente

  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Expose-Headers': '*',
    'Access-Control-Max-Age': '600',
  };
  function send(res, status, body, headers) {
    const h = Object.assign({}, cors, headers || {});
    if (body === undefined || body === null) { res.writeHead(status, h); return res.end(); }
    if (Buffer.isBuffer(body)) { res.writeHead(status, h); return res.end(body); }
    h['Content-Type'] = 'application/json';
    res.writeHead(status, h); res.end(JSON.stringify(body));
  }
  const readBody = req => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });

  function newSession(user) {
    const access = 'at_' + crypto.randomBytes(12).toString('hex');
    const refresh = 'rt_' + crypto.randomBytes(12).toString('hex');
    state.tokens[access] = { userId: user.id, expired: false };
    state.refresh[refresh] = { userId: user.id };
    const expires_in = 3600;
    return {
      access_token: access, token_type: 'bearer', expires_in,
      expires_at: Math.floor(Date.now() / 1000) + expires_in, refresh_token: refresh,
      user: { id: user.id, email: user.email, aud: 'authenticated', role: 'authenticated' },
    };
  }
  // Token noto ma scaduto?
  function isExpiredToken(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    return !!(m && state.tokens[m[1]] && state.tokens[m[1]].expired);
  }
  function authUser(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const t = m && state.tokens[m[1]];
    if (!t || t.expired) return null;
    return state.users.find(u => u.id === t.userId) || null;
  }
  const unauthorized = res => send(res, 401, { code: 401, error_code: 'bad_jwt', msg: 'invalid or expired JWT', message: 'JWT expired' });

  function pushNote(uid, a) {
    const k = uid + '/' + a.p_id;
    const cur = state.notes[k];
    const base = Number(a.p_base_rev);
    if (base === 0) {
      if (cur) return { conflict: true, row: cur };
    } else {
      if (!cur) return { conflict: true, row: null };
      if (cur.rev !== base) return { conflict: true, row: cur };
    }
    const row = {
      user_id: uid, id: a.p_id, path: a.p_path, nb: a.p_nb, title: a.p_title, body: a.p_body,
      created: a.p_created, modified: a.p_modified, deleted: !!a.p_deleted,
      rev: cur ? cur.rev + 1 : 1, updated_at: tick(),
    };
    state.notes[k] = row;
    return { ok: true, row };
  }

  async function handle(req, res) {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    if (req.method === 'OPTIONS') return send(res, 204);

    // Segue il link firmato: nessuna intestazione richiesta
    let m = /^\/storage\/v1\/object\/sign\/quaderno\/(.+)$/.exec(p);
    if (m && req.method === 'GET') {
      const path = decodeURIComponent(m[1]);
      const s = state.signed[u.searchParams.get('token')];
      const o = state.objects[path];
      if (!s || s.path !== path || !o) return send(res, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
      return send(res, 200, o.data, { 'Content-Type': o.type, 'Content-Length': o.data.length });
    }

    if (req.headers.apikey !== key) return send(res, 401, { message: 'No API key found in request', hint: 'No `apikey` request header or url param was found.' });

    if (p === '/auth/v1/token' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString() || '{}');
      const gt = u.searchParams.get('grant_type');
      if (gt === 'password') {
        const user = state.users.find(x => x.email === body.email && x.password === body.password);
        if (!user) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
        return send(res, 200, newSession(user));
      }
      if (gt === 'refresh_token') {
        if (refreshFail) return send(res, refreshFail, { message: 'Service Unavailable' });
        const r = state.refresh[body.refresh_token];
        const user = r && state.users.find(x => x.id === r.userId);
        if (!user) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token: Refresh Token Not Found' });
        delete state.refresh[body.refresh_token];
        return send(res, 200, newSession(user));
      }
      return send(res, 400, { error: 'unsupported_grant_type' });
    }
    if (p === '/auth/v1/logout' && req.method === 'POST') {
      const m2 = /^Bearer (.+)$/.exec(req.headers.authorization || '');
      if (m2) delete state.tokens[m2[1]];
      return send(res, 204);
    }

    const user = authUser(req);
    if (!user) {
      if (expStyle === '400' && p.startsWith('/storage/') && isExpiredToken(req)) {
        return send(res, 400, { statusCode: '400', error: 'InvalidJWT', message: '"exp" claim timestamp check failed' });
      }
      return unauthorized(res);
    }
    const uid = user.id;

    if ((m = /^\/rest\/v1\/(notes|notebooks)$/.exec(p))) {
      const table = m[1];
      if (req.headers['accept-profile'] !== 'quaderno' && req.headers['content-profile'] !== 'quaderno') {
        return send(res, 406, { code: 'PGRST106', message: 'The schema must be one of the following: public' });
      }
      if (req.method === 'GET') {
        let rows = Object.values(state[table]).filter(r => r.user_id === uid);
        const f = u.searchParams.get('updated_at');
        if (f) {
          const gt = /^gt\.(.+)$/.exec(f);
          if (gt) rows = rows.filter(r => Date.parse(r.updated_at) > Date.parse(gt[1]));
        }
        // order=col.asc|desc[,…] come PostgREST (solo le colonne dell'elenco)
        const ord = (u.searchParams.get('order') || '').split(',').filter(Boolean).map(x => x.split('.'));
        const cmp = (a, b, c) => {
          const x = c === 'updated_at' ? Date.parse(a[c]) : a[c], y = c === 'updated_at' ? Date.parse(b[c]) : b[c];
          return x < y ? -1 : x > y ? 1 : 0;
        };
        const cols = table === 'notes' ? ['id', 'updated_at', 'title', 'path', 'nb', 'rev'] : ['name', 'updated_at'];
        const bad = ord.find(([c]) => !cols.includes(c));
        if (bad) return send(res, 400, { code: '42703', message: 'column ' + table + '.' + bad[0] + ' does not exist' });
        rows.sort((a, b) => { for (const [c, dir] of ord) { const v = cmp(a, b, c); if (v) return dir === 'desc' ? -v : v; } return 0; });
        const off = Number(u.searchParams.get('offset') || 0);
        const lim = u.searchParams.get('limit');
        rows = rows.slice(off, lim ? off + Number(lim) : undefined);
        return send(res, 200, rows);
      }
      if (req.method === 'POST' && table === 'notebooks') {
        const b = JSON.parse((await readBody(req)).toString() || '{}');
        const k = uid + '/' + b.name;
        state.notebooks[k] = { user_id: uid, name: b.name, deleted: !!b.deleted, updated_at: tick() };
        return send(res, 201);
      }
      return send(res, 405, { message: 'method not allowed' });
    }

    if ((m = /^\/rest\/v1\/rpc\/(push_note|storage_usage)$/.exec(p)) && req.method === 'POST') {
      if (req.headers['content-profile'] !== 'quaderno') return send(res, 404, { code: 'PGRST202', message: 'Could not find the function' });
      const args = JSON.parse((await readBody(req)).toString() || '{}');
      if (m[1] === 'push_note') return send(res, 200, pushNote(uid, args));
      let sum = 0;
      for (const [k, o] of Object.entries(state.objects)) if (k.startsWith(uid + '/')) sum += o.data.length;
      return send(res, 200, sum);
    }

    if ((m = /^\/storage\/v1\/object\/quaderno\/(.+)$/.exec(p)) && req.method === 'POST') {
      const path = decodeURIComponent(m[1]);
      if (!path.startsWith(uid + '/')) return send(res, 403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
      const data = await readBody(req);
      if (state.objects[path] && req.headers['x-upsert'] !== 'true') {
        const body = { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' };
        return send(res, dupStyle === '400' ? 400 : 409, body);
      }
      state.objects[path] = { data, type: req.headers['content-type'] || 'application/octet-stream' };
      return send(res, 200, { Id: crypto.randomUUID(), Key: 'quaderno/' + path });
    }

    // Copia (come Supabase reale): chiavi con il prefisso utente; destinazione esistente = 400 statusCode 409
    if (p === '/storage/v1/object/copy' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)).toString() || '{}');
      if (b.bucketId !== 'quaderno') return send(res, 400, { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' });
      const src = String(b.sourceKey || ''), dst = String(b.destinationKey || '');
      if (!dst.startsWith(uid + '/')) return send(res, 403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
      const o = src.startsWith(uid + '/') && state.objects[src];
      if (!o) return send(res, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
      if (state.objects[dst]) return send(res, 400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
      state.objects[dst] = { data: Buffer.from(o.data), type: o.type };
      return send(res, 200, { Key: 'quaderno/' + dst });
    }

    if ((m = /^\/storage\/v1\/object\/authenticated\/quaderno\/(.+)$/.exec(p)) && (req.method === 'GET' || req.method === 'HEAD')) {
      const path = decodeURIComponent(m[1]);
      const o = path.startsWith(uid + '/') && state.objects[path];
      if (!o) return send(res, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
      const h = { 'Content-Type': o.type, 'Content-Length': o.data.length };
      if (req.method === 'HEAD') { res.writeHead(200, Object.assign({}, cors, h)); return res.end(); }
      return send(res, 200, o.data, h);
    }

    if ((m = /^\/storage\/v1\/object\/sign\/quaderno\/(.+)$/.exec(p)) && req.method === 'POST') {
      const path = decodeURIComponent(m[1]);
      if (!path.startsWith(uid + '/') || !state.objects[path]) return send(res, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
      const token = crypto.randomBytes(12).toString('hex');
      state.signed[token] = { path };
      return send(res, 200, { signedURL: '/object/sign/quaderno/' + m[1] + '?token=' + token });
    }

    // Elenco oggetti (come Supabase reale): solo il primo livello sotto `prefix`;
    // le "cartelle" hanno id e metadata null. Vale la RLS: solo gli oggetti dell'utente.
    if ((m = /^\/storage\/v1\/object\/list\/([^/]+)$/.exec(p)) && req.method === 'POST') {
      if (m[1] !== 'quaderno') return send(res, 200, []);
      const b = JSON.parse((await readBody(req)).toString() || '{}');
      const prefix = b.prefix ? String(b.prefix).replace(/\/+$/, '') + '/' : '';
      const seen = new Map();
      for (const [k, o] of Object.entries(state.objects)) {
        if (!k.startsWith(uid + '/') || !k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (!rest) continue;
        const i = rest.indexOf('/');
        if (i < 0) seen.set(rest, { name: rest, id: crypto.randomUUID(), updated_at: null, created_at: null, last_accessed_at: null, metadata: { size: o.data.length, mimetype: o.type } });
        else if (!seen.has(rest.slice(0, i))) seen.set(rest.slice(0, i), { name: rest.slice(0, i), id: null, updated_at: null, created_at: null, last_accessed_at: null, metadata: null });
      }
      let rows = [...seen.values()].sort((a, b2) => (a.name < b2.name ? -1 : a.name > b2.name ? 1 : 0));
      const off = Number(b.offset || 0);
      rows = rows.slice(off, b.limit ? off + Number(b.limit) : undefined);
      return send(res, 200, rows);
    }

    return send(res, 404, { message: 'not found: ' + req.method + ' ' + p });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(e => { try { send(res, 500, { message: String(e && e.message || e) }); } catch (_) {} });
  });
  const sockets = new Set();
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: 'http://127.0.0.1:' + server.address().port,
        key, state,
        setDuplicateStyle(s) { if (s !== '400' && s !== '409') throw new Error('stile non valido'); dupStyle = s; },
        failRefresh(status) { refreshFail = status || 0; },
        setExpiredStyle(s) { if (s !== '400' && s !== '401') throw new Error('stile non valido'); expStyle = s; },
        // Scade gli access token; con `anche` true anche i refresh token.
        expireTokens(anche) {
          for (const t of Object.values(state.tokens)) t.expired = true;
          if (anche) state.refresh = {};
        },
        stop() { return new Promise(r => { server.close(() => r()); for (const s of sockets) s.destroy(); }); },
      });
    });
  });
}

module.exports = { start };
