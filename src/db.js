import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { INTERVAL_KEYS } from './program.js';

export function openDb(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'lockin.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY, date TEXT NOT NULL, kind TEXT NOT NULL, minutes INTEGER,
      source TEXT NOT NULL DEFAULT 'manual', tonal_id TEXT UNIQUE, title TEXT,
      duration_s INTEGER, volume REAL, notes TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sets (
      id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL, key TEXT, name TEXT NOT NULL, weight REAL, reps INTEGER, mode TEXT
    );
    CREATE INDEX IF NOT EXISTS sets_key ON sets(key);
    CREATE INDEX IF NOT EXISTS sets_session_idx ON sets(session_id, idx);
    CREATE INDEX IF NOT EXISTS sessions_date ON sessions(date);
    CREATE TABLE IF NOT EXISTS swaps (id INTEGER PRIMARY KEY, date TEXT NOT NULL, from_key TEXT NOT NULL, to_key TEXT NOT NULL, reason TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS shots (id INTEGER PRIMARY KEY, date TEXT NOT NULL, kind TEXT NOT NULL, dose TEXT, note TEXT);
    CREATE TABLE IF NOT EXISTS save_receipts (
      kind TEXT NOT NULL, request_id TEXT NOT NULL, record_id INTEGER NOT NULL, fingerprint TEXT NOT NULL,
      reply TEXT, created_at INTEGER NOT NULL, UNIQUE(kind, request_id)
    );
  `);
  // Added after the first release; older databases get the column on startup.
  if (!db.prepare('PRAGMA table_info(sessions)').all().some((c) => c.name === 'effort')) db.exec('ALTER TABLE sessions ADD COLUMN effort TEXT');
  if (!db.prepare('PRAGMA table_info(sets)').all().some(c => c.name === 'movement_id')) {
    db.exec('ALTER TABLE sets ADD COLUMN movement_id TEXT');
  }
  if (!db.prepare('PRAGMA table_info(sets)').all().some(c => c.name === 'variant')) {
    db.exec('ALTER TABLE sets ADD COLUMN variant TEXT');
  }
  // Old app versions stored some timed movements with no mode. A temporary
  // view gives all readers the same classification without rewriting the log.
  const timed = [...INTERVAL_KEYS].map(key => "'" + key.replaceAll("'", "''") + "'").join(',');
  db.exec(`CREATE TEMP VIEW recorded_sets AS
    SELECT id, session_id, idx, key, name, weight, reps, movement_id, variant,
           CASE WHEN key IN (${timed}) THEN 'aero' ELSE mode END AS mode
    FROM sets`);
  const kv = {
    get(key, fallback = null) {
      const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
      return row ? JSON.parse(row.value) : fallback;
    },
    set(key, value) {
      db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
    },
  };
  return { db, kv };
}
