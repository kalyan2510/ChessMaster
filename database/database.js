'use strict';

/**
 * SQLite connection and schema bootstrap for ChessMaster.
 * Uses better-sqlite3 (synchronous, fast and transactional).
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const projectRoot = path.resolve(__dirname, '..');
const configuredPath = process.env.DB_PATH || path.join('database', 'chessmaster.db');
const dbPath = path.isAbsolute(configuredPath)
  ? configuredPath
  : path.resolve(projectRoot, configuredPath);

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    avatar TEXT NOT NULL DEFAULT 'knight',
    avatar_color TEXT NOT NULL DEFAULT 'emerald',
    rating INTEGER NOT NULL DEFAULT 1200,
    highest_rating INTEGER NOT NULL DEFAULT 1200,
    games_played INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL DEFAULT 'dark',
    board_theme TEXT NOT NULL DEFAULT 'green',
    piece_style TEXT NOT NULL DEFAULT 'classic',
    sound_enabled INTEGER NOT NULL DEFAULT 1,
    animations_enabled INTEGER NOT NULL DEFAULT 1,
    board_flip TEXT NOT NULL DEFAULT 'auto',
    timer_pref INTEGER NOT NULL DEFAULT 5,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL UNIQUE,
    white_id INTEGER NOT NULL REFERENCES users(id),
    black_id INTEGER REFERENCES users(id),
    time_control INTEGER NOT NULL,
    is_private INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'waiting',
    result TEXT,
    result_reason TEXT,
    fen TEXT NOT NULL,
    turn TEXT NOT NULL DEFAULT 'w',
    moves_json TEXT NOT NULL DEFAULT '[]',
    white_time_ms INTEGER NOT NULL,
    black_time_ms INTEGER NOT NULL,
    white_rating_delta INTEGER NOT NULL DEFAULT 0,
    black_rating_delta INTEGER NOT NULL DEFAULT 0,
    move_count INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,
    last_move_at INTEGER,
    ended_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_games_status ON games(status);
  CREATE INDEX IF NOT EXISTS idx_games_white ON games(white_id);
  CREATE INDEX IF NOT EXISTS idx_games_black ON games(black_id);
  CREATE INDEX IF NOT EXISTS idx_games_ended ON games(ended_at);

  CREATE TABLE IF NOT EXISTS friendships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    UNIQUE(requester_id, addressee_id)
  );
  CREATE INDEX IF NOT EXISTS idx_friendships_addressee ON friendships(addressee_id);
  CREATE INDEX IF NOT EXISTS idx_friendships_requester ON friendships(requester_id);

  CREATE TABLE IF NOT EXISTS puzzle_solves (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    puzzle_id TEXT NOT NULL,
    solved_date TEXT NOT NULL,
    solved_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, puzzle_id, solved_date)
  );
`);

module.exports = {
  db,
  dbPath
};
