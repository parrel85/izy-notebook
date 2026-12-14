'use strict';
// Client Supabase minimale (Auth, PostgREST, Storage) basato su fetch.
// Nessuna dipendenza: gira nel browser (window.Supa) e in Node (require).
// Indirizzo del progetto: si tollera quello copiato con /rest/v1/ (o /auth/v1, /storage/v1) in fondo.
function normUrl(u) {
  return String(u || '').trim().replace(/\/+$/, '').replace(/\/(rest|auth|storage)\/v1$/i, '');
}

function createSupa(cfg) {
  const base = normUrl(cfg.url);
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
    const p = (async () => {
      try {
        if (!rt) throw err('Sessione scaduta', { auth: true });
        const res = await raw(base + '/auth/v1/token?grant_type=refresh_token', {
          method: 'POST',
          headers: { apikey: key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: rt }),
        });
        if (!res.ok) {
          const body = await readJson(res);
          // Solo 400/401 dicono che il refresh token non vale più. Un 5xx/429 (progetto
          // in pausa, sovraccarico) è passeggero: la sessione resta, come senza rete.
          if (res.status !== 400 && res.status !== 401) {
            throw err('Server non raggiungibile (' + res.status + ')', { offline: true, transient: true, status: res.status, body });
          }
          throw err('Sessione scaduta', { auth: true });
        }
        setSession(await readJson(res));
      } catch (e) {
        if (e.offline) throw e;
        setSession(null);
        throw err('Sessione scaduta: accedi di nuovo', { auth: true });
      }
    })();
    refreshing = p;
    // Sempre liberato, anche se la promessa fallisce subito
    const clear = () => { if (refreshing === p) refreshing = null; };
    p.then(clear, clear);
    return p;
  }

  // Token scaduto: HTTP 401, oppure (Storage reale) 400/403 con corpo InvalidJWT / "exp".
  async function isExpired(res) {
    if (res.status === 401) return true;
    if (res.status !== 400 && res.status !== 403) return false;
    let body;
    try { body = JSON.parse(await res.clone().text()); } catch (_) { return false; }
    if (!body || typeof body !== 'object') return false;
    const msg = String(body.message || body.msg || '');
    return body.error === 'InvalidJWT' || String(body.statusCode) === '401' ||
      /jwt expired|token.*expired|"exp" claim/i.test(msg);
  }

  // Richiesta autenticata; se il token è scaduto rinnova una volta e ripete.
  async function authed(path, init) {
    if (!session) throw err('Non hai effettuato l\'accesso', { auth: true });
    if (session.expires_at && session.expires_at - 60 < Date.now() / 1000) await refresh();
    const go = () => raw(base + path, Object.assign({}, init, {
      headers: Object.assign({ apikey: key, Authorization: 'Bearer ' + session.access_token }, init.headers || {}),
    }));
    let res = await go();
    if (await isExpired(res)) {
      await refresh();
      res = await go();
      if (await isExpired(res)) { setSession(null); throw err('Sessione scaduta: accedi di nuovo', { auth: true }); }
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
      // Ordine stabile tra le pagine anche con updated_at uguali: chiave primaria come spareggio
      const tie = table === 'notebooks' ? 'name' : 'id';
      for (let off = 0; ; off += PAGE) {
        let q = '/rest/v1/' + table + '?select=*&order=updated_at.asc,' + tie + '.asc&limit=' + PAGE + '&offset=' + off;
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

    // Copia lato server (Storage: POST object/copy). 'ok' | 'exists' (destinazione già presente).
    async copy(from, to) {
      const res = await authed('/storage/v1/object/copy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bucketId: BUCKET, sourceKey: uidPath(from), destinationKey: uidPath(to) }),
      });
      if (res.ok) return 'ok';
      const body = await readJson(res);
      if (res.status === 409 || (body && typeof body === 'object' && String(body.statusCode) === '409')) return 'exists';
      throw httpError(res, body);
    },

    async size(path) {
      const url = '/storage/v1/object/authenticated/' + BUCKET + '/' + encPath(uidPath(path));
      const res = await authed(url, { method: 'HEAD', headers: {} });
      if (res.ok) { const n = Number(res.headers.get('content-length')); return Number.isFinite(n) ? n : null; }
      if (res.status === 404) return null;
      if (res.status !== 400 && res.status !== 403) throw httpError(res, null);
      // HEAD non ha corpo: per distinguere "assente" da un errore vero rileggo con GET (primo byte)
      const g = await authed(url, { method: 'GET', headers: { Range: 'bytes=0-0' } });
      if (g.ok) {
        const cr = /\/(\d+)$/.exec(g.headers.get('content-range') || '');
        const n = cr ? Number(cr[1]) : Number(g.headers.get('content-length'));
        return Number.isFinite(n) ? n : null;
      }
      const body = await readJson(g);
      if (g.status === 404 || (body && typeof body === 'object' && String(body.statusCode) === '404')) return null;
      throw httpError(g, body);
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
if (typeof module !== 'undefined') module.exports = { createSupa, normUrl }; else window.Supa = { createSupa, normUrl };
