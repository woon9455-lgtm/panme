-- 센터 판매현황 D1 스키마
-- centers = 센터(본사가 엶). login/pw_hash/salt 열은 예전 구조의 흔적(자리표시 'c:<id>').
-- members = 센터 회원(가입 후 본사가 center_id 지정). 서버가 처음 실행될 때 없으면 자동으로 만듦.
CREATE TABLE IF NOT EXISTS centers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,
  pw_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  name TEXT NOT NULL,
  brand TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',   -- open(본사가 만든 빈 자리) | pending | active | stopped
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  center_id INTEGER NOT NULL,               -- 0 = 본사 관리자
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  center_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  img TEXT NOT NULL DEFAULT '',
  pkg REAL NOT NULL DEFAULT 0,
  comp REAL NOT NULL DEFAULT 0,
  work REAL NOT NULL DEFAULT 0,
  pay REAL NOT NULL DEFAULT 0,
  supply REAL NOT NULL DEFAULT 0,
  settle REAL NOT NULL DEFAULT 0,
  cat TEXT NOT NULL DEFAULT '',             -- 카테고리 (예: 과자박스 > 2호 > 쿠키/비스킷)
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (center_id, code)
);
CREATE TABLE IF NOT EXISTS uploads (
  center_id INTEGER NOT NULL,
  ym TEXT NOT NULL,                         -- YYYY-MM
  filename TEXT NOT NULL DEFAULT '',
  items INTEGER NOT NULL DEFAULT 0,
  qty REAL NOT NULL DEFAULT 0,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (center_id, ym)
);
CREATE TABLE IF NOT EXISTS sales (
  center_id INTEGER NOT NULL,
  ym TEXT NOT NULL,
  code TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (center_id, ym, code)
);
CREATE TABLE IF NOT EXISTS images (
  code TEXT PRIMARY KEY,
  url TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,
  pw_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  center_id INTEGER,                        -- NULL = 아직 센터 지정 전
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | active | stopped
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- 답례품 구성: snacks = 과자 목록(본사 공용, 개당금액 unit = 올림((매입금액+배송비) ÷ 입수량))
-- gifts = 센터·코드별 구성. params = 비율·단가 입력값(JSON), items = [{s: 과자 id, q: 수량}]. 서버가 처음 실행될 때 없으면 자동으로 만듦.
CREATE TABLE IF NOT EXISTS snacks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  maker TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  buy REAL NOT NULL DEFAULT 0,
  ship REAL NOT NULL DEFAULT 0,
  per REAL NOT NULL DEFAULT 1,
  unit REAL NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS gifts (
  center_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0,
  params TEXT NOT NULL DEFAULT '{}',
  items TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (center_id, code)
);
