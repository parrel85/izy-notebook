'use strict';
// Client Supabase minimale (Auth, PostgREST, Storage) basato su fetch.
// Nessuna dipendenza: gira nel browser (window.Supa) e in Node (require).
function createSupa(cfg) {
  const base = String(cfg.url || '').replace(/\/+$/, '');
  const key = cfg.key;
  const doFetch = cfg.fetch || ((...a) => globalThis.fetch(...a));
  const onSession = cfg.onSession || (() => {});
  const SCHEMA = 'quaderno', BUCKET = 'quaderno', PAGE = 1000;
  let session = cfg.session || null;
  let refreshing = null;

  const encPath = p => String(p).split('/').map(encodeURIComponent).join('/');
  const setSession = s => { session = s; try { onSession(s); } catch (_) {} };

  function err(msg, props) { return Object.assign(new Error(msg), props || {}); }

  async function raw(url, init) {
    try { return await doFetch(url, init); }
    catch (e) { throw err('Rete non raggiungibile', { offline: true, cause: e }); }
  }
  async function readJson(res) {
    const t = await res.text();
    try { return t ? JSON.parse(t) : null; } catch (_) { return t; }
  }
  function httpError(res, body) {
    const m = body && typeof body === 'object' && (body.message || body.msg || body.error_description || body.error);
    return err('Errore del server (' + res.status + ')' + (m ? ': ' + m : ''), { status: res.status, body });
  }

  function refresh() {
    if (refreshing) return refreshing;
    const rt = session && session.refresh_token;
    refreshing = (async () => {
      try {
        if (!rt) throw err('Sessione scaduta', { auth: true });
        const res = await raw(base + '/auth/v1/token?grant_type=refresh_token', {
          method: 'POST',
          headers: { apikey: key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: rt }),
        });
        if (!res.ok) { await readJson(res); throw err('Sessione scaduta', { auth: true }); }
        const s = await readJson(res);
        setSession(s);
      } catch (e) {
        if (e.offline) throw e;
        setSession(null);
        throw err('Sessione scaduta: accedi di nuovo', { auth: true });
      } finally { refreshing = null; }
    })();
    return refreshing;
  }

  // Richiesta autenticata; su 401 rinnova una volta e ripete.
  async function authed(path, init) {
    if (!session) throw err('Non hai effettuato l\'accesso', { auth: true });
    const go = () => raw(base + path, Object.assign({}, init, {
      headers: Object.assign({ apikey: key, Authorization: 'Bearer ' + session.access_token }, init.headers || {}),
    }));
    let res = await go();
    if (res.status === 401) {
      await refresh();
      res = await go();
      if (res.status === 401) { setSession(null); throw err('Sessione scaduta: accedi di nuovo', { auth: true }); }
    }
    return res;
  }

  const uidPath = p => {
    if (!session) throw err('Non hai effettuato l\'accesso', { auth: true });
    return session.user.id + '/' + String(p).replace(/^\/+/, '');
  };

  return {
    user() { return session && session.user ? { id: session.user.id, email: session.user.email } : null; },

    async signIn(email, password) {
      const res = await raw(base + '/auth/v1/token?grant_type=password', {
        method: 'POST',
        headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const body = await readJson(res);
      if (res.status === 400 || res.status === 401) throw err('Email o password errate', { status: res.status });
      if (!res.ok) throw httpError(res, body);
      setSession(body);
      return { id: body.user.id, email: body.user.email };
    },

    async signOut() {
      const s = session;
      if (s) {
        try {
          await raw(base + '/auth/v1/logout', { method: 'POST', headers: { apikey: key, Authorization: 'Bearer ' + s.access_token } });
        } catch (_) { /* uscita locale comunque */ }
      }
      setSession(null);
    },

    async select(table, since) {
      const out = [];
      for (let off = 0; ; off += PAGE) {
        let q = '/rest/v1/' + table + '?select=*&order=updated_at.asc&limit=' + PAGE + '&offset=' + off;
        if (since) q += '&updated_at=gt.' + encodeURIComponent(since);
        const res = await authed(q, { method: 'GET', headers: { 'Accept-Profile': SCHEMA } });
        const body = await readJson(res);
        if (!res.ok) throw httpError(res, body);
        out.push(...body);
        if (body.length < PAGE) break;
      }
      return out;
    },

    async rpc(fn, args) {
      const res = await authed('/rest/v1/rpc/' + fn, {
        method: 'POST',
        headers: { 'Content-Profile': SCHEMA, 'Content-Type': 'application/json' },
        body: JSON.stringify(args || {}),
      });
      const body = await readJson(res);
      if (!res.ok) throw httpError(res, body);
      return body;
    },

    async upsert(table, row) {
      const res = await authed('/rest/v1/' + table, {
        method: 'POST',
        headers: { 'Content-Profile': SCHEMA, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(row),
      });
      if (!res.ok) throw httpError(res, await readJson(res));
    },

    async upload(path, blob, type) {
      const res = await authed('/storage/v1/object/' + BUCKET + '/' + encPath(uidPath(path)), {
        method: 'POST',
        headers: { 'Content-Type': type || 'application/octet-stream', 'x-upsert': 'false' },
        body: blob,
      });
      if (res.ok) return 'ok';
      const body = await readJson(res);
      // Supabase reale: duplicato = 409 oppure 400 con statusCode "409"
      if (res.status === 409 || (body && typeof body === 'object' && String(body.statusCode) === '409')) return 'exists';
      throw httpError(res, body);
    },

    async size(path) {
      const res = await authed('/storage/v1/object/authenticated/' + BUCKET + '/' + encPath(uidPath(path)), { method: 'HEAD', headers: {} });
      if (res.ok) { const n = Number(res.headers.get('content-length')); return Number.isFinite(n) ? n : null; }
      if (res.status === 404 || res.status === 400) return null;
      throw httpError(res, null);
    },

    async download(path) {
      const res = await authed('/storage/v1/object/authenticated/' + BUCKET + '/' + encPath(uidPath(path)), { method: 'GET', headers: {} });
      if (!res.ok) throw httpError(res, await readJson(res));
      return res.blob();
    },

    async signedUrl(path, secs) {
      const res = await authed('/storage/v1/object/sign/' + BUCKET + '/' + encPath(uidPath(path)), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresIn: secs || 3600 }),
      });
      const body = await readJson(res);
      if (!res.ok) throw httpError(res, body);
      return base + '/storage/v1' + body.signedURL;
    },
  };
}
if (typeof module !== 'undefined') module.exports = { createSupa }; else window.Supa = { createSupa };
