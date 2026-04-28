// src/state.js — SQLite state management
import Database from 'better-sqlite3';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dbPath = join(__dirname, '..', 'state.db');

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

// Initialize tables
db.exec(`
  CREATE TABLE IF NOT EXISTS plays (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_name TEXT,
    artist TEXT,
    ncm_id TEXT,
    reason TEXT,
    ts INTEGER DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT,
    content TEXT,
    ts INTEGER DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS prefs (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`);

// Play history
const stmtSavePlay = db.prepare(
  'INSERT INTO plays (song_name, artist, ncm_id, reason) VALUES (?, ?, ?, ?)'
);
export function savePlay(songName, artist, ncmId, reason) {
  stmtSavePlay.run(songName, artist, ncmId, reason);
}

export function getRecentPlays(limit = 20) {
  return db.prepare(
    'SELECT song_name, artist, ts FROM plays ORDER BY ts DESC LIMIT ?'
  ).all(limit);
}

// Prefs
const stmtSavePref = db.prepare(
  'INSERT OR REPLACE INTO prefs (key, value) VALUES (?, ?)'
);
export function savePref(key, value) {
  stmtSavePref.run(key, value);
}

export function getPref(key) {
  const row = db.prepare('SELECT value FROM prefs WHERE key = ?').get(key);
  return row ? row.value : null;
}

// Messages
const stmtSaveMessage = db.prepare(
  'INSERT INTO messages (role, content) VALUES (?, ?)'
);
export function saveMessage(role, content) {
  stmtSaveMessage.run(role, content);
}

export function getRecentMessages(limit = 20) {
  return db.prepare(
    'SELECT role, content FROM messages ORDER BY ts DESC LIMIT ?'
  ).all(limit);
}
