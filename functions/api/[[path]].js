// 센터 판매현황 API (Cloudflare Pages Functions + D1)
// 바인딩: DB (D1). 본사 관리자 계정은 처음 접속할 때 화면에서 만들고 settings 표에 저장됩니다.

const enc = new TextEncoder();
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const err = (msg, status = 400) => json({ error: msg }, status);
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[,원\s]/g, '')); return Number.isFinite(n) ? n : 0; };
const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const SESSION_DAYS = 14;

async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256));
}
function safeEq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
function cookie(req, name) { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)')); return m ? m[1] : ''; }

async function batch(db, stmts) { for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90)); }

async function whoami(env, req) {
  const t = cookie(req, 'sid'); if (!t) return null;
  const s = await env.DB.prepare('SELECT center_id, expires_at FROM sessions WHERE token = ?').bind(t).first();
  if (!s || s.expires_at < Date.now()) return null;
  if (s.center_id === 0) return { admin: true, id: 0, name: '본사', token: t };
  const c = await env.DB.prepare('SELECT id, login, name, brand, category, status FROM centers WHERE id = ?').bind(s.center_id).first();
  if (!c || c.status !== 'active') return null;
  return { admin: false, ...c, token: t };
}
async function newSession(env, centerId) {
  const token = rand(32);
  await env.DB.prepare('INSERT INTO sessions (token, center_id, expires_at) VALUES (?, ?, ?)').bind(token, centerId, Date.now() + SESSION_DAYS * 864e5).run();
  return `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}
// 관리자는 ?center=ID 로 대상 센터를 고름, 센터는 항상 자기 센터
function target(me, url, body) { if (!me.admin) return me.id; const v = parseInt(body?.center_id ?? url.searchParams.get('center'), 10); return Number.isFinite(v) && v > 0 ? v : null; }

export async function onRequest(ctx) {
  const { request: req, env } = ctx;
  if (!env.DB) return err('서버 DB가 아직 연결되지 않았습니다 (D1 바인딩 DB).', 500);
  const url = new URL(req.url), path = url.pathname.replace(/^\/api\/?/, '').replace(/\/$/, ''), m = req.method;
  let body = null;
  if (m !== 'GET' && m !== 'DELETE') { try { body = await req.json(); } catch (e) { body = {}; } }
  try {
    /* ---------- 인증 ---------- */
    const setting = k => env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(k).first().then(r => r ? r.value : null);
    const adminLogin = await setting('admin_login');
    if (path === 'setup' && m === 'GET') return json({ needAdmin: !adminLogin });
    if (path === 'admin-setup' && m === 'POST') {
      if (adminLogin) return err('관리자 계정이 이미 있습니다.', 403);
      const login = str(body.login, 40).toLowerCase(), pw = String(body.pw || '');
      if (!/^[a-z0-9_.-]{4,40}$/.test(login)) return err('아이디는 영문 소문자·숫자 4자 이상으로 정해주세요.');
      if (pw.length < 8) return err('비밀번호는 8자 이상으로 정해주세요.');
      if (await env.DB.prepare('SELECT 1 FROM centers WHERE login = ?').bind(login).first()) return err('센터가 이미 쓰는 아이디입니다.');
      const salt = rand(16), st = env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING');
      await env.DB.batch([st.bind('admin_login', login), st.bind('admin_salt', salt), st.bind('admin_hash', await hashPw(pw, salt))]);
      return json({ ok: true }, 200, { 'set-cookie': await newSession(env, 0) });
    }
    if (path === 'signup' && m === 'POST') {
      const login = str(body.login, 40).toLowerCase(), pw = String(body.pw || ''), name = str(body.name, 80);
      if (!/^[a-z0-9_.-]{4,40}$/.test(login)) return err('아이디는 영문 소문자·숫자 4자 이상으로 정해주세요.');
      if (login === adminLogin || login === 'admin') return err('사용할 수 없는 아이디입니다.');
      if (pw.length < 8) return err('비밀번호는 8자 이상으로 정해주세요.');
      if (!name) return err('이름(센터명)을 입력해주세요.');
      if (await env.DB.prepare('SELECT 1 FROM centers WHERE login = ?').bind(login).first()) return err('이미 있는 아이디입니다.');
      const salt = rand(16);
      await env.DB.prepare('INSERT INTO centers (login, pw_hash, salt, name) VALUES (?, ?, ?, ?)').bind(login, await hashPw(pw, salt), salt, name).run();
      return json({ ok: true, pending: true });
    }
    if (path === 'login' && m === 'POST') {
      const login = str(body.login, 40).toLowerCase(), pw = String(body.pw || '');
      if (adminLogin && login === adminLogin) {
        const [salt, hash] = await Promise.all([setting('admin_salt'), setting('admin_hash')]);
        if (!safeEq(await hashPw(pw, salt), hash)) return err('아이디 또는 비밀번호가 맞지 않습니다.', 401);
        return json({ ok: true }, 200, { 'set-cookie': await newSession(env, 0) });
      }
      const c = await env.DB.prepare('SELECT id, pw_hash, salt, status FROM centers WHERE login = ?').bind(login).first();
      if (!c || !safeEq(await hashPw(pw, c.salt), c.pw_hash)) return err('아이디 또는 비밀번호가 맞지 않습니다.', 401);
      if (c.status === 'pending') return err('가입 승인을 기다리는 중입니다. 본사에서 센터를 지정하면 로그인할 수 있어요.', 403);
      if (c.status !== 'active') return err('사용이 중지된 계정입니다. 본사에 문의해주세요.', 403);
      return json({ ok: true }, 200, { 'set-cookie': await newSession(env, c.id) });
    }
    if (path === 'logout' && m === 'POST') {
      const t = cookie(req, 'sid'); if (t) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(t).run();
      return json({ ok: true }, 200, { 'set-cookie': 'sid=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
    }

    const me = await whoami(env, req);
    if (!me) return err('로그인이 필요합니다.', 401);

    if (path === 'me' && m === 'GET') return json({ admin: me.admin, id: me.id, name: me.name, brand: me.brand || '', category: me.category || '', login: me.login || 'admin' });
    if (path === 'password' && m === 'POST' && me.admin) {
      const [salt0, hash0] = await Promise.all([setting('admin_salt'), setting('admin_hash')]);
      if (!safeEq(await hashPw(String(body.old || ''), salt0), hash0)) return err('지금 비밀번호가 맞지 않습니다.');
      if (String(body.pw || '').length < 8) return err('새 비밀번호는 8자 이상으로 정해주세요.');
      const salt = rand(16), st = env.DB.prepare('UPDATE settings SET value = ? WHERE key = ?');
      await env.DB.batch([st.bind(salt, 'admin_salt'), st.bind(await hashPw(String(body.pw), salt), 'admin_hash')]);
      return json({ ok: true });
    }
    if (path === 'password' && m === 'POST' && !me.admin) {
      const c = await env.DB.prepare('SELECT pw_hash, salt FROM centers WHERE id = ?').bind(me.id).first();
      if (!safeEq(await hashPw(String(body.old || ''), c.salt), c.pw_hash)) return err('지금 비밀번호가 맞지 않습니다.');
      if (String(body.pw || '').length < 8) return err('새 비밀번호는 8자 이상으로 정해주세요.');
      const salt = rand(16); await env.DB.prepare('UPDATE centers SET pw_hash = ?, salt = ? WHERE id = ?').bind(await hashPw(String(body.pw), salt), salt, me.id).run();
      return json({ ok: true });
    }

    /* ---------- 전체 데이터 ---------- */
    if (path === 'data' && m === 'GET') {
      const where = me.admin ? '' : ' WHERE center_id = ?', b = me.admin ? [] : [me.id];
      const q = (sql) => env.DB.prepare(sql + where).bind(...b).all().then(r => r.results);
      const [products, sales, uploads, settings, images, centers] = await Promise.all([
        q('SELECT center_id, code, name, img, pkg, comp, work, pay, supply, settle FROM products'),
        q('SELECT center_id, ym, code, qty FROM sales'),
        q('SELECT center_id, ym, filename, items, qty, uploaded_at FROM uploads'),
        env.DB.prepare("SELECT key, value FROM settings WHERE key NOT LIKE 'admin_%'").all().then(r => r.results),
        env.DB.prepare('SELECT code, url FROM images').all().then(r => r.results),
        me.admin ? env.DB.prepare('SELECT id, login, name, brand, category, contact, status, created_at FROM centers ORDER BY brand, category, name').all().then(r => r.results)
          : Promise.resolve([{ id: me.id, login: me.login, name: me.name, brand: me.brand, category: me.category, status: 'active' }]),
      ]);
      return json({ me: { admin: me.admin, id: me.id, name: me.name }, products, sales, uploads, settings: Object.fromEntries(settings.map(s => [s.key, s.value])), images, centers });
    }

    /* ---------- 상품 ---------- */
    if (path === 'products' && m === 'PUT') {
      const cid = target(me, url, body); if (!cid) return err('센터를 골라주세요.');
      const items = Array.isArray(body.items) ? body.items.slice(0, 5000) : [];
      const st = env.DB.prepare(`INSERT INTO products (center_id, code, name, img, pkg, comp, work, pay, supply, settle, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?, datetime('now'))
        ON CONFLICT(center_id, code) DO UPDATE SET name=excluded.name, img=excluded.img, pkg=excluded.pkg, comp=excluded.comp, work=excluded.work, pay=excluded.pay, supply=excluded.supply, settle=excluded.settle, updated_at=excluded.updated_at`);
      const stmts = items.filter(p => str(p.code, 60)).map(p => st.bind(cid, str(p.code, 60), str(p.name, 200) || str(p.code, 60), str(p.img, 500), num(p.pkg), num(p.comp), num(p.work), num(p.pay), num(p.supply), num(p.settle)));
      await batch(env.DB, stmts);
      return json({ ok: true, saved: stmts.length });
    }
    if (path.startsWith('products/') && m === 'DELETE') {
      const cid = target(me, url); if (!cid) return err('센터를 골라주세요.');
      await env.DB.prepare('DELETE FROM products WHERE center_id = ? AND code = ?').bind(cid, decodeURIComponent(path.slice(9))).run();
      return json({ ok: true });
    }

    /* ---------- 월별 판매 (센터·월마다 파일 1개, 다시 올리면 덮어쓰기) ---------- */
    if (path.startsWith('sales/')) {
      const ym = path.slice(6); if (!YM.test(ym)) return err('월 형식이 잘못됐습니다.');
      const cid = target(me, url, body); if (!cid) return err('센터를 골라주세요.');
      if (m === 'PUT') {
        const rows = Object.entries(body.rows || {}).filter(([c, q]) => str(c, 60) && num(q)).slice(0, 10000);
        const ins = env.DB.prepare('INSERT INTO sales (center_id, ym, code, qty) VALUES (?, ?, ?, ?)');
        const qty = rows.reduce((s, [, q]) => s + num(q), 0);
        await batch(env.DB, [
          env.DB.prepare('DELETE FROM sales WHERE center_id = ? AND ym = ?').bind(cid, ym),
          env.DB.prepare(`INSERT INTO uploads (center_id, ym, filename, items, qty, uploaded_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
            ON CONFLICT(center_id, ym) DO UPDATE SET filename=excluded.filename, items=excluded.items, qty=excluded.qty, uploaded_at=excluded.uploaded_at`).bind(cid, ym, str(body.filename, 200), rows.length, qty),
          ...rows.map(([c, q]) => ins.bind(cid, ym, str(c, 60), num(q))),
        ]);
        return json({ ok: true, items: rows.length, qty });
      }
      if (m === 'DELETE') {
        await env.DB.batch([env.DB.prepare('DELETE FROM sales WHERE center_id = ? AND ym = ?').bind(cid, ym), env.DB.prepare('DELETE FROM uploads WHERE center_id = ? AND ym = ?').bind(cid, ym)]);
        return json({ ok: true });
      }
    }

    /* ---------- 본사 전용 ---------- */
    if (!me.admin) return err('본사 관리자만 할 수 있습니다.', 403);
    if (path === 'images' && m === 'PUT') {
      const st = env.DB.prepare('INSERT INTO images (code, url) VALUES (?, ?) ON CONFLICT(code) DO UPDATE SET url = excluded.url');
      const stmts = Object.entries(body.map || {}).slice(0, 20000).filter(([c, u]) => str(c, 60) && /^https?:\/\//.test(u)).map(([c, u]) => st.bind(str(c, 60), str(u, 500)));
      await batch(env.DB, stmts);
      await env.DB.prepare("UPDATE products SET img = (SELECT url FROM images WHERE images.code = products.code) WHERE img = '' AND code IN (SELECT code FROM images)").run();
      return json({ ok: true, saved: stmts.length });
    }
    if (path === 'settings' && m === 'PUT') {
      const st = env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      await env.DB.batch(['rate', 'aov'].filter(k => k in body).map(k => st.bind(k, String(num(body[k])))));
      return json({ ok: true });
    }
    const cm = path.match(/^centers\/(\d+)$/);
    if (cm && m === 'PATCH') {
      const id = +cm[1], sets = [], vals = [];
      for (const k of ['name', 'brand', 'category', 'contact']) if (k in body) { sets.push(k + ' = ?'); vals.push(str(body[k], 80)); }
      if ('status' in body) { if (!['pending', 'active', 'stopped'].includes(body.status)) return err('상태 값이 잘못됐습니다.'); sets.push('status = ?'); vals.push(body.status); }
      if (body.pw) { if (String(body.pw).length < 8) return err('비밀번호는 8자 이상이어야 합니다.'); const salt = rand(16); sets.push('pw_hash = ?', 'salt = ?'); vals.push(await hashPw(String(body.pw), salt), salt); }
      if (!sets.length) return err('바꿀 내용이 없습니다.');
      await env.DB.prepare(`UPDATE centers SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
      if (body.status && body.status !== 'active') await env.DB.prepare('DELETE FROM sessions WHERE center_id = ?').bind(id).run();
      return json({ ok: true });
    }
    if (cm && m === 'DELETE') {
      const id = +cm[1];
      await env.DB.batch(['sessions', 'products', 'sales', 'uploads'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE center_id = ?`).bind(id)).concat(env.DB.prepare('DELETE FROM centers WHERE id = ?').bind(id)));
      return json({ ok: true });
    }
    return err('없는 요청입니다.', 404);
  } catch (e) {
    return err('서버 오류: ' + (e && e.message || e), 500);
  }
}
