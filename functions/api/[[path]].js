import SNACKS from '../../data/snacks.json';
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

// 센터(centers)와 회원(members)은 따로. 센터는 본사가 열고, 회원은 가입 후 본사가 센터에 지정.
// centers 표의 login/pw_hash/salt 열은 예전 구조의 흔적이라 'c:<id>' 같은 자리표시만 씀.
const PRESET = [['위플기프트', '선물', ['과자선물 - 나무1', '과자선물 - 나무2']],
  ['위플기프트', '답례', ['과자답례 - 지메1', '과자답례 - 지메2', '과자답례 - 나무1', '과자답례 - 나무2', '과자답례 - 나무3', '과자답례 - 나무4', '과자답례 - 사닥1', '과자답례 - 사닥2', '과자답례 - 슈가', '과자답례 - 판다', '행사답례 - 나무1', '행사답례 - 지메1', '셀프포장 - P1']]];
// 과자 목록 저장: 같은 이름은 나온 순서(첫째, 둘째…)끼리 맞춰서 id를 유지하고, 구성에 쓰이지 않는 옛 과자만 지움
async function saveSnacks(db, rows) {
  const old = (await db.prepare('SELECT id, name FROM snacks ORDER BY seq, id').all()).results, byName = {};
  for (const o of old) (byName[o.name] ||= []).push(o.id);
  const used = new Set();
  for (const g of (await db.prepare('SELECT items FROM gifts').all()).results) for (const i of JSON.parse(g.items || '[]')) used.add(i.s);
  const upd = db.prepare('UPDATE snacks SET maker = ?, name = ?, buy = ?, ship = ?, per = ?, unit = ?, seq = ? WHERE id = ?');
  const ins = db.prepare('INSERT INTO snacks (maker, name, buy, ship, per, unit, seq) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const keep = new Set(), stmts = [], seen = {};
  rows.forEach((r, i) => { const n = seen[r.name] = (seen[r.name] || 0) + 1, id = (byName[r.name] || [])[n - 1], unit = Math.ceil((r.buy + r.ship) / r.per);
    if (id) { keep.add(id); stmts.push(upd.bind(r.maker, r.name, r.buy, r.ship, r.per, unit, i, id)); } else stmts.push(ins.bind(r.maker, r.name, r.buy, r.ship, r.per, unit, i)); });
  const del = db.prepare('DELETE FROM snacks WHERE id = ?'), gone = old.filter(o => !keep.has(o.id));
  stmts.push(...gone.filter(o => !used.has(o.id)).map(o => del.bind(o.id)));
  await batch(db, stmts);
  return { saved: rows.length, kept: gone.filter(o => used.has(o.id)).length };
}
let migrated = false;
async function migrate(env) {
  if (migrated) return;
  const db = env.DB;
  await db.prepare(`CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT, login TEXT NOT NULL UNIQUE, pw_hash TEXT NOT NULL, salt TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '', center_id INTEGER, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
  const v = await db.prepare("SELECT value FROM settings WHERE key = 'schema_v'").first();
  if (!v || v.value < '3') {
    // 예전 구조: centers 한 줄이 계정이었음 → 회원으로 옮기기
    const old = (await db.prepare("SELECT * FROM centers WHERE pw_hash <> ''").all()).results;
    for (const c of old) {
      if (c.status === 'pending') {
        await db.batch([db.prepare("INSERT OR IGNORE INTO members (login, pw_hash, salt, name, center_id, status, created_at) VALUES (?, ?, ?, ?, NULL, 'pending', ?)").bind(c.login, c.pw_hash, c.salt, c.name, c.created_at),
          db.prepare('DELETE FROM centers WHERE id = ?').bind(c.id)]);
      } else {
        await db.batch([db.prepare("INSERT OR IGNORE INTO members (login, pw_hash, salt, name, center_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(c.login, c.pw_hash, c.salt, c.name, c.id, c.status === 'active' ? 'active' : 'stopped', c.created_at),
          db.prepare("UPDATE centers SET login = ?, pw_hash = '', salt = '', status = 'active' WHERE id = ?").bind('c:' + c.id, c.id)]);
      }
    }
    await db.prepare("DELETE FROM centers WHERE status = 'open'").run();
    await db.prepare("UPDATE centers SET login = 'c:' || id WHERE login NOT LIKE 'c:%'").run();
    // 보내주신 센터 목록 열기 (같은 이름이 없을 때만)
    for (const [br, ca, ns] of PRESET) for (const n of ns) {
      if (!await db.prepare('SELECT 1 FROM centers WHERE name = ?').bind(n).first())
        await db.prepare("INSERT INTO centers (login, pw_hash, salt, name, brand, category, status) VALUES (?, '', '', ?, ?, ?, 'active')").bind('c:' + rand(6), n, br, ca).run();
    }
    await db.prepare("UPDATE centers SET login = 'c:' || id WHERE login NOT LIKE 'c:' || id").run();
    await db.batch([db.prepare('DELETE FROM sessions WHERE center_id <> 0'),
      db.prepare("INSERT INTO settings (key, value) VALUES ('schema_v', '3') ON CONFLICT(key) DO UPDATE SET value = '3'")]);
  }
  // 상품 카테고리 열 (없으면 추가)
  const cols = (await db.prepare('PRAGMA table_info(products)').all()).results.map(c => c.name);
  if (!cols.includes('cat')) await db.prepare("ALTER TABLE products ADD COLUMN cat TEXT NOT NULL DEFAULT ''").run();
  // 카톤비 직접 입력 열 (NULL이면 비율로 계산)
  if (!cols.includes('fee')) await db.prepare('ALTER TABLE products ADD COLUMN fee REAL').run();
  // 카톤비(택배포장박스)·배송작업비 열
  if (!cols.includes('box')) await db.prepare('ALTER TABLE products ADD COLUMN box REAL NOT NULL DEFAULT 0').run();
  if (!cols.includes('ship')) await db.prepare('ALTER TABLE products ADD COLUMN ship REAL NOT NULL DEFAULT 0').run();
  // 한 번만: 실부업비를 시스템부업비의 80%로 채우기 (요청에 따른 임시 값)
  if (!await db.prepare("SELECT 1 FROM settings WHERE key = 'pay_fill_80'").first()) {
    await db.batch([db.prepare('UPDATE products SET pay = work * 0.8 WHERE work > 0'),
      db.prepare("INSERT INTO settings (key, value) VALUES ('pay_fill_80', '1') ON CONFLICT(key) DO UPDATE SET value = '1'")]);
  }
  // 답례품 구성: 과자 목록(본사 공용) + 코드별 구성(센터별)
  await db.batch([db.prepare(`CREATE TABLE IF NOT EXISTS snacks (id INTEGER PRIMARY KEY AUTOINCREMENT, maker TEXT NOT NULL DEFAULT '', name TEXT NOT NULL,
    buy REAL NOT NULL DEFAULT 0, ship REAL NOT NULL DEFAULT 0, per REAL NOT NULL DEFAULT 1, unit REAL NOT NULL DEFAULT 0, seq INTEGER NOT NULL DEFAULT 0)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS gifts (center_id INTEGER NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', seq INTEGER NOT NULL DEFAULT 0,
    params TEXT NOT NULL DEFAULT '{}', items TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (center_id, code))`)]);
  // 한 번만: 답례점검 엑셀 '과자' 탭의 과자 목록 넣기 (data/snacks.json)
  if (!await db.prepare("SELECT 1 FROM settings WHERE key = 'snacks_seed_v'").first()) {
    await saveSnacks(db, SNACKS);
    await db.prepare("INSERT INTO settings (key, value) VALUES ('snacks_seed_v', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
  }
  migrated = true;
}
async function whoami(env, req) {
  const t = cookie(req, 'sid'); if (!t) return null;
  const s = await env.DB.prepare('SELECT center_id, expires_at FROM sessions WHERE token = ?').bind(t).first();   // center_id 열 = 회원 id (0 = 본사)
  if (!s || s.expires_at < Date.now()) return null;
  if (s.center_id === 0) return { admin: true, id: 0, name: '본사', token: t };
  const r = await env.DB.prepare('SELECT m.id AS mid, m.login, m.status AS ms, c.id, c.name, c.brand, c.category, c.status AS cs FROM members m JOIN centers c ON c.id = m.center_id WHERE m.id = ?').bind(s.center_id).first();
  if (!r || r.ms !== 'active' || r.cs !== 'active') return null;
  return { admin: false, id: r.id, mid: r.mid, login: r.login, name: r.name, brand: r.brand, category: r.category, token: t };
}
async function newSession(env, memberId) {
  const token = rand(32);
  await env.DB.prepare('INSERT INTO sessions (token, center_id, expires_at) VALUES (?, ?, ?)').bind(token, memberId, Date.now() + SESSION_DAYS * 864e5).run();
  return `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}
// 관리자는 ?center=ID 로 대상 센터를 고름, 센터는 항상 자기 센터
function target(me, url, body) { if (!me.admin) return me.id; const v = parseInt(body?.center_id ?? url.searchParams.get('center'), 10); return Number.isFinite(v) && v > 0 ? v : null; }

export async function onRequest(ctx) {
  const { request: req, env } = ctx;
  if (!env.DB) return err('서버 DB가 아직 연결되지 않았습니다 (D1 바인딩 DB).', 500);
  await migrate(env);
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
      if (await env.DB.prepare('SELECT 1 FROM members WHERE login = ?').bind(login).first()) return err('센터 회원이 이미 쓰는 아이디입니다.');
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
      if (await env.DB.prepare('SELECT 1 FROM members WHERE login = ?').bind(login).first()) return err('이미 있는 아이디입니다.');
      const salt = rand(16);
      await env.DB.prepare('INSERT INTO members (login, pw_hash, salt, name) VALUES (?, ?, ?, ?)').bind(login, await hashPw(pw, salt), salt, name).run();
      return json({ ok: true, pending: true });
    }
    if (path === 'login' && m === 'POST') {
      const login = str(body.login, 40).toLowerCase(), pw = String(body.pw || '');
      if (adminLogin && login === adminLogin) {
        const [salt, hash] = await Promise.all([setting('admin_salt'), setting('admin_hash')]);
        if (!safeEq(await hashPw(pw, salt), hash)) return err('아이디 또는 비밀번호가 맞지 않습니다.', 401);
        return json({ ok: true }, 200, { 'set-cookie': await newSession(env, 0) });
      }
      const c = await env.DB.prepare('SELECT m.id, m.pw_hash, m.salt, m.status, m.center_id, c.status AS cs FROM members m LEFT JOIN centers c ON c.id = m.center_id WHERE m.login = ?').bind(login).first();
      if (!c || !safeEq(await hashPw(pw, c.salt), c.pw_hash)) return err('아이디 또는 비밀번호가 맞지 않습니다.', 401);
      if (c.status === 'pending') return err('가입 승인을 기다리는 중입니다. 본사에서 센터를 지정하면 로그인할 수 있어요.', 403);
      if (c.status !== 'active' || !c.center_id || c.cs !== 'active') return err('사용이 중지된 계정입니다. 본사에 문의해주세요.', 403);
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
      const c = await env.DB.prepare('SELECT pw_hash, salt FROM members WHERE id = ?').bind(me.mid).first();
      if (!safeEq(await hashPw(String(body.old || ''), c.salt), c.pw_hash)) return err('지금 비밀번호가 맞지 않습니다.');
      if (String(body.pw || '').length < 8) return err('새 비밀번호는 8자 이상으로 정해주세요.');
      const salt = rand(16); await env.DB.prepare('UPDATE members SET pw_hash = ?, salt = ? WHERE id = ?').bind(await hashPw(String(body.pw), salt), salt, me.mid).run();
      return json({ ok: true });
    }

    /* ---------- 전체 데이터 ---------- */
    if (path === 'data' && m === 'GET') {
      const where = me.admin ? '' : ' WHERE center_id = ?', b = me.admin ? [] : [me.id];
      const q = (sql) => env.DB.prepare(sql + where).bind(...b).all().then(r => r.results);
      // 판매(sales)는 여기서 읽지 않음: 화면이 고른 기간만 /api/sales 로 따로 받아감 (D1 읽기 줄이기)
      const [products, uploads, settings, images, centers, members] = await Promise.all([
        q('SELECT center_id, code, name, img, cat, pkg, comp, fee, work, box, ship, pay, supply, settle FROM products'),
        q('SELECT center_id, ym, filename, items, qty, uploaded_at FROM uploads'),
        env.DB.prepare("SELECT key, value FROM settings WHERE key NOT LIKE 'admin_%' AND key <> 'schema_v'").all().then(r => r.results),
        env.DB.prepare('SELECT code, url FROM images').all().then(r => r.results),
        me.admin ? env.DB.prepare('SELECT id, name, brand, category, status, created_at FROM centers ORDER BY id').all().then(r => r.results)
          : Promise.resolve([{ id: me.id, name: me.name, brand: me.brand, category: me.category, status: 'active' }]),
        me.admin ? env.DB.prepare('SELECT id, login, name, center_id, status, created_at FROM members ORDER BY id').all().then(r => r.results) : Promise.resolve([]),
      ]);
      return json({ me: { admin: me.admin, id: me.id, name: me.name, login: me.login || '' }, products, uploads, settings: Object.fromEntries(settings.map(s => [s.key, s.value])), images, centers, members });
    }

    /* ---------- 상품 ---------- */
    if (path === 'products' && m === 'PUT') {
      const cid = target(me, url, body); if (!cid) return err('센터를 골라주세요.');
      const items = Array.isArray(body.items) ? body.items.slice(0, 5000) : [];
      // cat(카테고리)은 보낸 항목에만 덮어씀. 안 보내면 원래 값 유지
      const st = env.DB.prepare(`INSERT INTO products (center_id, code, name, img, pkg, comp, work, pay, supply, settle, cat, fee, box, ship, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now'))
        ON CONFLICT(center_id, code) DO UPDATE SET name=excluded.name, img=excluded.img, pkg=excluded.pkg, comp=excluded.comp, work=excluded.work, pay=excluded.pay, supply=excluded.supply, settle=excluded.settle,
        cat = CASE WHEN ? THEN excluded.cat ELSE products.cat END, fee = CASE WHEN ? THEN excluded.fee ELSE products.fee END, box = CASE WHEN ? THEN excluded.box ELSE products.box END, ship = CASE WHEN ? THEN excluded.ship ELSE products.ship END, updated_at=excluded.updated_at`);
      const stmts = items.filter(p => str(p.code, 60)).map(p => st.bind(cid, str(p.code, 60), str(p.name, 200) || str(p.code, 60), str(p.img, 500), num(p.pkg), num(p.comp), num(p.work), num(p.pay), num(p.supply), num(p.settle), str(p.cat, 200), p.fee == null || p.fee === '' ? null : num(p.fee), num(p.box), num(p.ship), 'cat' in p ? 1 : 0, 'fee' in p ? 1 : 0, 'box' in p ? 1 : 0, 'ship' in p ? 1 : 0));
      await batch(env.DB, stmts);
      return json({ ok: true, saved: stmts.length });
    }
    // 여러 상품 한 번에 삭제 (센터 계정은 자기 센터 것만)
    if (path === 'products/delete' && m === 'POST') {
      const items = Array.isArray(body?.items) ? body.items.slice(0, 5000) : [];
      const st = env.DB.prepare('DELETE FROM products WHERE center_id = ? AND code = ?');
      const stmts = items.map(it => [me.admin ? parseInt(it.center_id, 10) : me.id, str(it.code, 60)]).filter(([c, code]) => c > 0 && code).map(([c, code]) => st.bind(c, code));
      if (!stmts.length) return err('지울 상품을 골라주세요.');
      await batch(env.DB, stmts);
      return json({ ok: true, deleted: stmts.length });
    }
    if (path.startsWith('products/') && m === 'DELETE') {
      const cid = target(me, url); if (!cid) return err('센터를 골라주세요.');
      await env.DB.prepare('DELETE FROM products WHERE center_id = ? AND code = ?').bind(cid, decodeURIComponent(path.slice(9))).run();
      return json({ ok: true });
    }

    /* ---------- 기간 판매 조회: 한 센터의 from~to 달만 (기본키 center_id, ym 범위로 읽어서 필요한 줄만 읽음) ---------- */
    if (path === 'sales' && m === 'GET') {
      const cid = target(me, url); if (!cid) return err('센터를 골라주세요.');
      const from = url.searchParams.get('from') || '', to = url.searchParams.get('to') || '';
      if (!YM.test(from) || !YM.test(to) || from > to) return err('기간 형식이 잘못됐습니다.');
      const rows = (await env.DB.prepare('SELECT ym, code, qty FROM sales WHERE center_id = ? AND ym BETWEEN ? AND ?').bind(cid, from, to).all()).results;
      return json({ center_id: cid, from, to, rows });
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

    /* ---------- 답례품 구성 (과자 목록 + 코드별 구성) ---------- */
    if (path === 'gift' && m === 'GET') {
      const cid = target(me, url);
      const snacks = (await env.DB.prepare('SELECT id, maker, name, buy, ship, per, unit FROM snacks ORDER BY seq, id').all()).results;
      const gifts = cid ? (await env.DB.prepare('SELECT code, name, seq, params, items, updated_at FROM gifts WHERE center_id = ? ORDER BY seq, code').bind(cid).all()).results
        .map(g => ({ ...g, params: JSON.parse(g.params || '{}'), items: JSON.parse(g.items || '[]') })) : [];
      return json({ center_id: cid, snacks, gifts });
    }
    if (path === 'gift' && m === 'PUT') {
      const cid = target(me, url, body); if (!cid) return err('센터를 골라주세요.');
      const list = Array.isArray(body.gifts) ? body.gifts.slice(0, 2000) : [];
      const st = env.DB.prepare(`INSERT INTO gifts (center_id, code, name, seq, params, items, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(center_id, code) DO UPDATE SET name = excluded.name, seq = excluded.seq, params = excluded.params, items = excluded.items, updated_at = excluded.updated_at`);
      const P = ['base', 'subR', 'snackR', 'label', 'workR', 'box', 'ship', 'costR', 'wFee', 'pbFee'];
      const stmts = list.filter(g => str(g.code, 60)).map(g => {
        const params = Object.fromEntries(P.filter(k => g.params && g.params[k] != null && g.params[k] !== '').map(k => [k, num(g.params[k])]));
        const items = (Array.isArray(g.items) ? g.items : []).slice(0, 60).map(i => ({ s: parseInt(i.s, 10) || 0, q: num(i.q) })).filter(i => i.s > 0);
        return st.bind(cid, str(g.code, 60), str(g.name, 200), parseInt(g.seq, 10) || 0, JSON.stringify(params), JSON.stringify(items));
      });
      await batch(env.DB, stmts);
      return json({ ok: true, saved: stmts.length });
    }
    if (path === 'gift/delete' && m === 'POST') {
      const cid = target(me, url, body); if (!cid) return err('센터를 골라주세요.');
      const codes = (Array.isArray(body.codes) ? body.codes : []).map(c => str(c, 60)).filter(Boolean).slice(0, 2000);
      const st = env.DB.prepare('DELETE FROM gifts WHERE center_id = ? AND code = ?');
      await batch(env.DB, codes.map(c => st.bind(cid, c)));
      return json({ ok: true, deleted: codes.length });
    }
    // 과자 목록은 본사만 바꿈. 같은 이름은 나온 순서(첫째, 둘째…)끼리 맞춰서 id를 유지하고, 구성에 쓰이지 않는 옛 과자만 지움
    if (path === 'gift/snacks' && m === 'PUT') {
      if (!me.admin) return err('과자 목록은 본사 관리자만 바꿀 수 있습니다.', 403);
      const rows = (Array.isArray(body.items) ? body.items : []).slice(0, 5000).map(r => ({ maker: str(r.maker, 80), name: str(r.name, 200), buy: num(r.buy), ship: num(r.ship), per: num(r.per) || 1 })).filter(r => r.name);
      if (!rows.length) return err('과자 목록이 비어 있습니다.');
      const r = await saveSnacks(env.DB, rows);
      return json({ ok: true, ...r });
    }

    // 과자 하나씩 지우기 (본사만). 어느 센터든 구성에 쓰이고 있는 과자는 남겨둠
    if (path === 'gift/snacks/delete' && m === 'POST') {
      if (!me.admin) return err('과자 목록은 본사 관리자만 바꿀 수 있습니다.', 403);
      const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(i => parseInt(i, 10)).filter(i => i > 0))].slice(0, 5000);
      const used = new Set();
      for (const g of (await env.DB.prepare('SELECT items FROM gifts').all()).results) for (const i of JSON.parse(g.items || '[]')) used.add(i.s);
      const del = ids.filter(i => !used.has(i)), st = env.DB.prepare('DELETE FROM snacks WHERE id = ?');
      await batch(env.DB, del.map(i => st.bind(i)));
      return json({ ok: true, deleted_ids: del, kept_ids: ids.filter(i => used.has(i)) });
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
    if (path === 'centers' && m === 'POST') {
      const name = str(body.name, 80); if (!name) return err('센터명을 입력해주세요.');
      if (await env.DB.prepare('SELECT 1 FROM centers WHERE name = ?').bind(name).first()) return err('같은 이름의 센터가 이미 있습니다.');
      const r = await env.DB.prepare("INSERT INTO centers (login, pw_hash, salt, name, brand, category, status) VALUES (?, '', '', ?, ?, ?, 'active')").bind('c:' + rand(6), name, str(body.brand, 40), str(body.category, 40)).run();
      await env.DB.prepare("UPDATE centers SET login = 'c:' || id WHERE id = ?").bind(r.meta.last_row_id).run();
      return json({ ok: true });
    }
    const cm = path.match(/^centers\/(\d+)$/);
    if (cm && m === 'PATCH') {
      const id = +cm[1], sets = [], vals = [];
      for (const k of ['name', 'brand', 'category']) if (k in body) { sets.push(k + ' = ?'); vals.push(str(body[k], 80)); }
      if ('status' in body) { if (!['active', 'stopped'].includes(body.status)) return err('상태 값이 잘못됐습니다.'); sets.push('status = ?'); vals.push(body.status); }
      if (!sets.length) return err('바꿀 내용이 없습니다.');
      await env.DB.prepare(`UPDATE centers SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
      return json({ ok: true });
    }
    if (cm && m === 'DELETE') {
      const id = +cm[1];
      await env.DB.batch(['products', 'sales', 'uploads'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE center_id = ?`).bind(id)).concat(
        env.DB.prepare("UPDATE members SET center_id = NULL, status = 'pending' WHERE center_id = ?").bind(id),
        env.DB.prepare('DELETE FROM centers WHERE id = ?').bind(id)));
      return json({ ok: true });
    }
    const mm = path.match(/^members\/(\d+)$/);
    if (mm && m === 'PATCH') {
      const id = +mm[1], sets = [], vals = [];
      if ('center_id' in body) {
        const cid = parseInt(body.center_id, 10);
        if (cid) { if (!await env.DB.prepare('SELECT 1 FROM centers WHERE id = ?').bind(cid).first()) return err('없는 센터입니다.'); sets.push('center_id = ?', "status = 'active'"); vals.push(cid); }
        else sets.push('center_id = NULL', "status = 'pending'");
      }
      if ('status' in body) { if (!['active', 'stopped'].includes(body.status)) return err('상태 값이 잘못됐습니다.'); sets.push('status = ?'); vals.push(body.status); }
      if ('name' in body) { sets.push('name = ?'); vals.push(str(body.name, 80)); }
      if (body.pw) { if (String(body.pw).length < 8) return err('비밀번호는 8자 이상이어야 합니다.'); const salt = rand(16); sets.push('pw_hash = ?', 'salt = ?'); vals.push(await hashPw(String(body.pw), salt), salt); }
      if (!sets.length) return err('바꿀 내용이 없습니다.');
      await env.DB.prepare(`UPDATE members SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
      if ('center_id' in body || (body.status && body.status !== 'active') || body.pw) await env.DB.prepare('DELETE FROM sessions WHERE center_id = ?').bind(id).run();
      return json({ ok: true });
    }
    if (mm && m === 'DELETE') {
      const id = +mm[1];
      await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE center_id = ?').bind(id), env.DB.prepare('DELETE FROM members WHERE id = ?').bind(id)]);
      return json({ ok: true });
    }
    return err('없는 요청입니다.', 404);
  } catch (e) {
    return err('서버 오류: ' + (e && e.message || e), 500);
  }
}
