'use strict';

/**
 * ChessMaster - Online Chess Arena
 * Full-stack real-time multiplayer chess server.
 *
 * Stack: Node.js, Express, Socket.IO, SQLite (better-sqlite3), bcrypt, chess.js
 */

require('dotenv').config({ quiet: true });

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcrypt');
const { Server } = require('socket.io');
const { Chess } = require('chess.js');
const { db, dbPath } = require('./database/database');

/* -------------------------------------------------------------------------- */
/* Configuration                                                              */
/* -------------------------------------------------------------------------- */

const PORT = Number(process.env.PORT) || 3000;
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';
const SESSION_DAYS = Math.max(1, Number(process.env.SESSION_DAYS) || 30);
const DAY_MS = 24 * 60 * 60 * 1000;
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32 || process.env.SESSION_SECRET.includes('replace-with')) {
  console.error('\n[FATAL] SESSION_SECRET is missing or too weak.');
  console.error('Copy .env.example to .env and set a long random SESSION_SECRET (32+ characters).\n');
  process.exit(1);
}

const SESSION_SECRET = process.env.SESSION_SECRET;
const SESSION_COOKIE_NAME = 'chessmaster.sid';
const BCRYPT_ROUNDS = 12;
const STARTING_RATING = 1200;
const ELO_K = 32;
const TIME_CONTROLS = [1, 3, 5, 10, 15];
const AVATARS = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'];
const AVATAR_COLORS = ['emerald', 'gold', 'crimson', 'ocean', 'violet', 'slate'];
const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const PUBLIC_DIR = path.join(__dirname, 'public');

const SETTING_RULES = {
  theme: ['dark', 'light'],
  boardTheme: ['green', 'brown', 'blue', 'slate'],
  pieceStyle: ['classic', 'outline', 'neon'],
  boardFlip: ['white', 'black', 'auto']
};

const DEFAULT_SETTINGS = {
  theme: 'dark',
  boardTheme: 'green',
  pieceStyle: 'classic',
  soundEnabled: true,
  animationsEnabled: true,
  boardFlip: 'auto',
  timerPref: 5
};

/* -------------------------------------------------------------------------- */
/* Daily puzzles (verified on boot)                                           */
/* -------------------------------------------------------------------------- */

const PUZZLES = [
  {
    id: 'rook-lift',
    title: 'The Rook Lift',
    prompt: 'White to move. Find the checkmate in one.',
    hint: 'The back rank is completely undefended.',
    fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1',
    line: [{ from: 'e1', to: 'e8' }]
  },
  {
    id: 'long-corridor',
    title: 'Down the Open File',
    prompt: 'White to move. Deliver checkmate.',
    hint: 'A heavy piece loves an open file leading to the enemy king.',
    fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',
    line: [{ from: 'a1', to: 'a8' }]
  },
  {
    id: 'queen-delivery',
    title: 'Queen on the Back Rank',
    prompt: 'White to move. Find the mate in one.',
    hint: 'The black king is trapped behind its own pawns.',
    fen: '6k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1',
    line: [{ from: 'd1', to: 'd8' }]
  },
  {
    id: 'smothered-mate',
    title: 'Smothered Mate',
    prompt: 'White to move. Finish the attack with a checkmate.',
    hint: 'A knight is at its most dangerous next to a boxed-in king.',
    fen: '6rk/6pp/8/6N1/8/8/8/6K1 w - - 0 1',
    line: [{ from: 'g5', to: 'f7' }]
  },
  {
    id: 'scholars-mate',
    title: "Scholar's Mate",
    prompt: 'White to move. Punish the careless knight move.',
    hint: 'The bishop on c4 eyes the weakest square around the king.',
    fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
    line: [{ from: 'h5', to: 'f7' }]
  },
  {
    id: 'ladder-mate',
    title: 'Ladder to the Top',
    prompt: 'White to move. Complete the ladder mate.',
    hint: 'One rook guards the seventh rank while the other delivers the final blow.',
    fen: '7k/6R1/6K1/8/8/8/8/R7 w - - 0 1',
    line: [{ from: 'a1', to: 'a8' }]
  },
  {
    id: 'back-rank-sacrifice',
    title: 'The Back-Rank Sacrifice',
    prompt: 'White to move. Force checkmate in two moves.',
    hint: 'Give up the queen to deflect the defender of the back rank.',
    fen: '1r4k1/5ppp/8/8/8/3Q4/5PPP/3R2K1 w - - 0 1',
    line: [
      { from: 'd3', to: 'd8' },
      { from: 'b8', to: 'd8', reply: true },
      { from: 'd1', to: 'd8' }
    ]
  }
];

/* -------------------------------------------------------------------------- */
/* Small utilities                                                            */
/* -------------------------------------------------------------------------- */

function utcDateKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function dayOfYearUTC(date = new Date()) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const today = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.floor((today - start) / DAY_MS);
}

function getDailyPuzzle(date = new Date()) {
  const index = (dayOfYearUTC(date) - 1 + PUZZLES.length) % PUZZLES.length;
  return PUZZLES[index];
}

function otherColor(color) {
  return color === 'white' ? 'black' : 'white';
}

function isValidUsername(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_]{3,20}$/.test(value);
}

function isValidEmail(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

function cleanPersonName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

function isValidFullName(value) {
  return typeof value === 'string' && value.length >= 2 && value.length <= 60 && /^[\p{L}\p{M}][\p{L}\p{M}' .-]*$/u.test(value);
}

function isValidDisplayName(value) {
  return typeof value === 'string' && value.length >= 2 && value.length <= 40 && /^[\p{L}\p{M}0-9][\p{L}\p{M}0-9 _.'-]*$/u.test(value);
}

function isValidPassword(value) {
  return typeof value === 'string'
    && value.length >= 8
    && Buffer.byteLength(value, 'utf8') <= 72
    && /[A-Za-z]/.test(value)
    && /\d/.test(value);
}

function normalizeRoomCode(value) {
  return String(value || '').trim().toUpperCase();
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

function safeInt(value) {
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function publicPlayer(row) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatar: row.avatar,
    avatarColor: row.avatar_color,
    rating: row.rating,
    highestRating: row.highest_rating,
    gamesPlayed: row.games_played,
    wins: row.wins,
    losses: row.losses,
    draws: row.draws
  };
}

function serializeUser(row, settings = null) {
  const data = {
    ...publicPlayer(row),
    email: row.email,
    fullName: row.full_name,
    createdAt: row.created_at
  };
  if (settings) data.settings = settings;
  return data;
}

function statsFromUser(row) {
  const games = row.games_played || 0;
  return {
    rating: row.rating,
    highestRating: row.highest_rating,
    gamesPlayed: games,
    wins: row.wins,
    losses: row.losses,
    draws: row.draws,
    winRate: games > 0 ? Math.round((row.wins / games) * 1000) / 10 : 0
  };
}

/* -------------------------------------------------------------------------- */
/* Prepared statements                                                        */
/* -------------------------------------------------------------------------- */

const stmts = {
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  userByUsername: db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE'),
  userByLogin: db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE'),
  settingsByUser: db.prepare('SELECT * FROM user_settings WHERE user_id = ?'),
  insertSettings: db.prepare(`
    INSERT INTO user_settings (user_id, theme, board_theme, piece_style, sound_enabled, animations_enabled, board_flip, timer_pref, updated_at)
    VALUES (?, 'dark', 'green', 'classic', 1, 1, 'auto', 5, ?)
  `),
  gameById: db.prepare('SELECT * FROM games WHERE id = ?'),
  gameByRoom: db.prepare('SELECT * FROM games WHERE room_code = ?'),
  insertGame: db.prepare(`
    INSERT INTO games (room_code, white_id, black_id, time_control, is_private, status, result, result_reason,
      fen, turn, moves_json, white_time_ms, black_time_ms, white_rating_delta, black_rating_delta, move_count,
      started_at, last_move_at, ended_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)
  `)
};

/* -------------------------------------------------------------------------- */
/* Settings helpers                                                           */
/* -------------------------------------------------------------------------- */

function settingsRowToObject(row) {
  return {
    theme: row.theme,
    boardTheme: row.board_theme,
    pieceStyle: row.piece_style,
    soundEnabled: !!row.sound_enabled,
    animationsEnabled: !!row.animations_enabled,
    boardFlip: row.board_flip,
    timerPref: row.timer_pref
  };
}

function getSettings(userId) {
  let row = stmts.settingsByUser.get(userId);
  if (!row) {
    stmts.insertSettings.run(userId, Date.now());
    row = stmts.settingsByUser.get(userId);
  }
  return settingsRowToObject(row);
}

/* -------------------------------------------------------------------------- */
/* Session store (SQLite backed)                                              */
/* -------------------------------------------------------------------------- */

class SQLiteSessionStore extends session.Store {
  constructor() {
    super();
    this.getStmt = db.prepare('SELECT sess, expires_at FROM sessions WHERE sid = ?');
    this.setStmt = db.prepare(`
      INSERT INTO sessions (sid, sess, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires_at = excluded.expires_at
    `);
    this.deleteStmt = db.prepare('DELETE FROM sessions WHERE sid = ?');
    this.touchStmt = db.prepare('UPDATE sessions SET expires_at = ? WHERE sid = ?');
    this.cleanStmt = db.prepare('DELETE FROM sessions WHERE expires_at < ?');
  }

  get(sid, callback) {
    try {
      const row = this.getStmt.get(sid);
      if (!row) return callback(null, null);
      if (row.expires_at < Date.now()) {
        this.deleteStmt.run(sid);
        return callback(null, null);
      }
      return callback(null, JSON.parse(row.sess));
    } catch (err) {
      return callback(err);
    }
  }

  set(sid, sess, callback) {
    try {
      const expiresAt = sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + SESSION_DAYS * DAY_MS;
      this.setStmt.run(sid, JSON.stringify(sess), expiresAt);
      if (callback) callback(null);
    } catch (err) {
      if (callback) callback(err);
    }
  }

  destroy(sid, callback) {
    try {
      this.deleteStmt.run(sid);
      if (callback) callback(null);
    } catch (err) {
      if (callback) callback(err);
    }
  }

  touch(sid, sess, callback) {
    try {
      const expiresAt = sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + SESSION_DAYS * DAY_MS;
      this.touchStmt.run(expiresAt, sid);
      if (callback) callback(null);
    } catch (err) {
      if (callback) callback(err);
    }
  }
}

const sessionStore = new SQLiteSessionStore();
setInterval(() => {
  try { sessionStore.cleanStmt.run(Date.now()); } catch (err) { console.error('Session cleanup failed:', err.message); }
}, 15 * 60 * 1000).unref();

const sessionMiddleware = session({
  name: SESSION_COOKIE_NAME,
  secret: SESSION_SECRET,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: COOKIE_SECURE,
    maxAge: null
  }
});

/* -------------------------------------------------------------------------- */
/* Express application & security middleware                                  */
/* -------------------------------------------------------------------------- */

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e5,
  pingTimeout: 20000,
  pingInterval: 25000
});

if (COOKIE_SECURE) app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));

// Static assets only - HTML pages are served through explicit, protected routes.
app.use('/css', express.static(path.join(PUBLIC_DIR, 'css'), { maxAge: IS_PRODUCTION ? '1h' : 0 }));
app.use('/js', express.static(path.join(PUBLIC_DIR, 'js'), { maxAge: IS_PRODUCTION ? '1h' : 0 }));
app.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets'), { maxAge: IS_PRODUCTION ? '1d' : 0 }));

app.use(sessionMiddleware);

// Lightweight in-memory rate limiter for authentication endpoints.
const authAttempts = new Map();
function authRateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const entry = authAttempts.get(key);
    if (!entry || entry.resetAt < now) {
      authAttempts.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' });
    }
    return next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of authAttempts) if (entry.resetAt < now) authAttempts.delete(key);
}, 5 * 60 * 1000).unref();

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Please sign in to continue.' });
  const user = stmts.userById.get(req.session.userId);
  if (!user) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'Your session is no longer valid. Please sign in again.' });
  }
  req.user = user;
  return next();
}

function requirePageAuth(req, res, next) {
  if (!req.session.userId) {
    const target = encodeURIComponent(req.originalUrl || '/dashboard');
    return res.redirect(`/login?next=${target}`);
  }
  const user = stmts.userById.get(req.session.userId);
  if (!user) {
    return req.session.destroy(() => res.redirect('/login'));
  }
  return next();
}

function redirectIfAuthed(req, res, next) {
  if (req.session.userId && stmts.userById.get(req.session.userId)) return res.redirect('/dashboard');
  return next();
}

/* -------------------------------------------------------------------------- */
/* Page routes                                                                */
/* -------------------------------------------------------------------------- */

function page(name) {
  return (req, res) => res.sendFile(path.join(PUBLIC_DIR, name));
}

app.get('/', redirectIfAuthed, page('index.html'));
app.get('/index.html', redirectIfAuthed, (req, res) => res.redirect('/'));
app.get('/login', redirectIfAuthed, page('login.html'));
app.get('/signup', redirectIfAuthed, page('signup.html'));
app.get('/login.html', (req, res) => res.redirect('/login'));
app.get('/signup.html', (req, res) => res.redirect('/signup'));
app.get('/dashboard', requirePageAuth, page('dashboard.html'));
app.get('/dashboard.html', (req, res) => res.redirect('/dashboard'));
app.get('/game', requirePageAuth, page('game.html'));
app.get('/game.html', (req, res) => res.redirect('/game'));
app.get('/profile', requirePageAuth, page('profile.html'));
app.get('/profile.html', (req, res) => res.redirect('/profile'));
app.get('/settings', requirePageAuth, page('settings.html'));
app.get('/settings.html', (req, res) => res.redirect('/settings'));

/* -------------------------------------------------------------------------- */
/* Auth API                                                                   */
/* -------------------------------------------------------------------------- */

app.post('/api/auth/signup', authRateLimit(20, 30 * 60 * 1000), asyncHandler(async (req, res) => {
  const body = req.body || {};
  const fullName = cleanPersonName(body.fullName);
  const username = String(body.username || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

  if (!isValidFullName(fullName)) {
    return res.status(400).json({ error: 'Enter your full name (2-60 letters, spaces, apostrophes, hyphens or dots).', field: 'fullName' });
  }
  if (!isValidUsername(username)) {
    return res.status(400).json({ error: 'Username must be 3-20 characters using letters, numbers or underscores.', field: 'username' });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.', field: 'email' });
  }
  if (!isValidPassword(password)) {
    return res.status(400).json({ error: 'Password must be 8-72 characters and include at least one letter and one number.', field: 'password' });
  }
  if (password !== confirmPassword) {
    return res.status(400).json({ error: 'Passwords do not match.', field: 'confirmPassword' });
  }

  const existing = db.prepare('SELECT username, email FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE').get(username, email);
  if (existing) {
    if (existing.username.toLowerCase() === username.toLowerCase()) {
      return res.status(409).json({ error: 'That username is already taken.', field: 'username' });
    }
    return res.status(409).json({ error: 'An account with that email already exists.', field: 'email' });
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const now = Date.now();
  try {
    const createUser = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO users (full_name, username, email, password_hash, display_name, avatar, avatar_color, created_at)
        VALUES (?, ?, ?, ?, ?, 'knight', 'emerald', ?)
      `).run(fullName, username, email, passwordHash, fullName, now);
      stmts.insertSettings.run(info.lastInsertRowid, now);
      return info.lastInsertRowid;
    });
    createUser();
  } catch (err) {
    if (String(err.code || '').startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: 'That username or email is already registered.' });
    }
    throw err;
  }

  return res.status(201).json({ success: true, message: 'Account created successfully. You can now sign in.', username });
}));

app.post('/api/auth/login', authRateLimit(40, 15 * 60 * 1000), asyncHandler(async (req, res) => {
  const body = req.body || {};
  const login = String(body.login || body.identifier || '').trim();
  const password = typeof body.password === 'string' ? body.password : '';
  const remember = body.remember === true || body.remember === 'true' || body.remember === 'on' || body.remember === 1;

  if (!login || !password) {
    return res.status(400).json({ error: 'Enter your username/email and password.' });
  }
  if (login.length > 254 || password.length > 200) {
    return res.status(400).json({ error: 'Invalid login details.' });
  }

  const user = stmts.userByLogin.get(login, login);
  const genericError = 'Invalid username/email or password.';
  if (!user) {
    // Perform a dummy compare to keep response timing less revealing.
    await bcrypt.compare(password, '$2b$12$C6UzMDM.H6dfI/f/IKcEeO7b1l8Y/8Xx7yQ9G1pM3nO6hR5VJ0xKq');
    return res.status(401).json({ error: genericError });
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) return res.status(401).json({ error: genericError });

  await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
  req.session.userId = user.id;
  req.session.cookie.maxAge = remember ? SESSION_DAYS * DAY_MS : null;

  await new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

  const settings = getSettings(user.id);
  return res.json({
    success: true,
    message: `Welcome back, ${user.display_name || user.username}!`,
    user: serializeUser(user, settings)
  });
}));

app.post('/api/auth/logout', (req, res) => {
  const finish = () => {
    res.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE, path: '/' });
    res.json({ success: true });
  };
  if (!req.session) return finish();
  return req.session.destroy(() => finish());
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const settings = getSettings(req.user.id);
  res.json({ user: serializeUser(req.user, settings), stats: statsFromUser(req.user) });
});

/* -------------------------------------------------------------------------- */
/* Settings API                                                               */
/* -------------------------------------------------------------------------- */

app.get('/api/settings', requireAuth, (req, res) => {
  res.json({ settings: getSettings(req.user.id) });
});

app.patch('/api/settings', requireAuth, (req, res) => {
  const body = req.body || {};
  if (typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ error: 'Invalid settings payload.' });

  const updates = {};
  const allowedKeys = ['theme', 'boardTheme', 'pieceStyle', 'soundEnabled', 'animationsEnabled', 'boardFlip', 'timerPref'];

  for (const key of Object.keys(body)) {
    if (!allowedKeys.includes(key)) return res.status(400).json({ error: `Unknown setting: ${key}` });
  }

  for (const key of Object.keys(SETTING_RULES)) {
    if (key in body) {
      if (!SETTING_RULES[key].includes(body[key])) return res.status(400).json({ error: `Invalid value for ${key}.` });
      updates[key] = body[key];
    }
  }
  for (const key of ['soundEnabled', 'animationsEnabled']) {
    if (key in body) {
      if (typeof body[key] !== 'boolean') return res.status(400).json({ error: `Invalid value for ${key}.` });
      updates[key] = body[key] ? 1 : 0;
    }
  }
  if ('timerPref' in body) {
    if (!TIME_CONTROLS.includes(Number(body.timerPref))) return res.status(400).json({ error: 'Invalid timer preference.' });
    updates.timerPref = Number(body.timerPref);
  }

  const keys = Object.keys(updates);
  if (!keys.length) return res.status(400).json({ error: 'No valid settings were provided.' });

  const columnMap = {
    theme: 'theme',
    boardTheme: 'board_theme',
    pieceStyle: 'piece_style',
    soundEnabled: 'sound_enabled',
    animationsEnabled: 'animations_enabled',
    boardFlip: 'board_flip',
    timerPref: 'timer_pref'
  };

  getSettings(req.user.id); // ensure row exists
  const setClause = keys.map((key) => `${columnMap[key]} = ?`).join(', ');
  const values = keys.map((key) => updates[key]);
  db.prepare(`UPDATE user_settings SET ${setClause}, updated_at = ? WHERE user_id = ?`).run(...values, Date.now(), req.user.id);

  res.json({ success: true, settings: getSettings(req.user.id) });
});

/* -------------------------------------------------------------------------- */
/* Profile, leaderboard & friends API                                         */
/* -------------------------------------------------------------------------- */

const FRIEND_GAME_SELECT = `
  SELECT id, username, display_name, avatar, avatar_color, rating, highest_rating, games_played, wins, losses, draws, created_at
  FROM users
`;

function friendCard(row, online) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatar: row.avatar,
    avatarColor: row.avatar_color,
    rating: row.rating,
    online: !!online,
    createdAt: row.created_at
  };
}

app.get('/api/profile', requireAuth, (req, res) => {
  const user = stmts.userById.get(req.user.id);
  const settings = getSettings(user.id);
  res.json({
    user: serializeUser(user, settings),
    stats: statsFromUser(user),
    recentGames: getUserGames(user.id, 40, 0).games
  });
});

app.patch('/api/profile', requireAuth, (req, res) => {
  const body = req.body || {};
  const updates = {};

  if ('displayName' in body) {
    const displayName = cleanPersonName(body.displayName);
    if (!isValidDisplayName(displayName)) {
      return res.status(400).json({ error: 'Display name must be 2-40 characters using letters, numbers, spaces or simple punctuation.', field: 'displayName' });
    }
    updates.display_name = displayName;
  }
  if ('avatar' in body) {
    if (!AVATARS.includes(body.avatar)) return res.status(400).json({ error: 'Choose a valid avatar.', field: 'avatar' });
    updates.avatar = body.avatar;
  }
  if ('avatarColor' in body) {
    if (!AVATAR_COLORS.includes(body.avatarColor)) return res.status(400).json({ error: 'Choose a valid avatar colour.', field: 'avatarColor' });
    updates.avatar_color = body.avatarColor;
  }

  const keys = Object.keys(updates);
  if (!keys.length) return res.status(400).json({ error: 'Nothing to update.' });

  const setClause = keys.map((key) => `${key} = ?`).join(', ');
  db.prepare(`UPDATE users SET ${setClause} WHERE id = ?`).run(...keys.map((key) => updates[key]), req.user.id);
  scheduleLobbyUpdate();
  const user = stmts.userById.get(req.user.id);
  res.json({ success: true, message: 'Profile updated successfully.', user: serializeUser(user, getSettings(user.id)), stats: statsFromUser(user) });
});

app.get('/api/leaderboard', requireAuth, (req, res) => {
  const players = db.prepare(`
    SELECT id, username, display_name, avatar, avatar_color, rating, highest_rating, games_played, wins, losses, draws
    FROM users
    ORDER BY rating DESC, wins DESC, games_played ASC, username COLLATE NOCASE ASC
    LIMIT 100
  `).all().map((row, index) => ({
    rank: index + 1,
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatar: row.avatar,
    avatarColor: row.avatar_color,
    rating: row.rating,
    highestRating: row.highest_rating,
    gamesPlayed: row.games_played,
    wins: row.wins,
    losses: row.losses,
    draws: row.draws,
    winRate: row.games_played > 0 ? Math.round((row.wins / row.games_played) * 1000) / 10 : 0
  }));
  res.json({ players });
});

app.get('/api/friends', requireAuth, (req, res) => {
  const me = req.user.id;
  const rows = db.prepare(`
    SELECT f.id AS friendship_id, f.status, f.requester_id, f.addressee_id, f.created_at AS friends_since,
      u.id, u.username, u.display_name, u.avatar, u.avatar_color, u.rating, u.highest_rating,
      u.games_played, u.wins, u.losses, u.draws, u.created_at
    FROM friendships f
    JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
    WHERE f.requester_id = ? OR f.addressee_id = ?
    ORDER BY f.created_at DESC
  `).all(me, me, me);

  const friends = [];
  const incoming = [];
  const outgoing = [];

  for (const row of rows) {
    if (row.status === 'accepted') {
      friends.push({ ...friendCard(row, isOnline(row.id)), friendsSince: row.friends_since, friendshipId: row.friendship_id });
    } else if (row.addressee_id === me) {
      incoming.push({ requestId: row.friendship_id, ...friendCard(row, isOnline(row.id)), requestedAt: row.friends_since });
    } else {
      outgoing.push({ requestId: row.friendship_id, ...friendCard(row, isOnline(row.id)), requestedAt: row.friends_since });
    }
  }
  friends.sort((a, b) => Number(b.online) - Number(a.online) || a.displayName.localeCompare(b.displayName));
  res.json({ friends, incoming, outgoing });
});

function getRelation(meId, otherId) {
  const row = db.prepare(`
    SELECT id, status, requester_id, addressee_id FROM friendships
    WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
  `).get(meId, otherId, otherId, meId);
  if (!row) return { relation: 'none', requestId: null };
  if (row.status === 'accepted') return { relation: 'friend', requestId: row.id };
  if (row.requester_id === meId) return { relation: 'outgoing', requestId: row.id };
  return { relation: 'incoming', requestId: row.id };
}

app.get('/api/players/search', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ players: [] });
  const like = `%${escapeLike(q)}%`;
  const rows = db.prepare(`
    ${FRIEND_GAME_SELECT}
    WHERE id != ? AND (username LIKE ? ESCAPE '\\' COLLATE NOCASE OR display_name LIKE ? ESCAPE '\\' COLLATE NOCASE)
    ORDER BY CASE WHEN username LIKE ? ESCAPE '\\' COLLATE NOCASE THEN 0 ELSE 1 END, username COLLATE NOCASE ASC
    LIMIT 8
  `).all(req.user.id, like, like, `${escapeLike(q)}%`);
  const players = rows.map((row) => ({
    ...friendCard(row, isOnline(row.id)),
    ...getRelation(req.user.id, row.id)
  }));
  res.json({ players });
});

app.post('/api/friends/request', requireAuth, (req, res) => {
  const username = String((req.body || {}).username || '').trim();
  if (!isValidUsername(username)) return res.status(400).json({ error: 'Enter a valid username.' });
  const target = stmts.userByUsername.get(username);
  if (!target) return res.status(404).json({ error: 'No player with that username was found.' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'You cannot add yourself as a friend.' });

  const relation = getRelation(req.user.id, target.id);
  if (relation.relation === 'friend') return res.status(409).json({ error: 'You are already friends.' });
  if (relation.relation === 'outgoing') return res.status(409).json({ error: 'Friend request already sent.' });
  if (relation.relation === 'incoming') return res.status(409).json({ error: 'This player has already sent you a friend request. Check your incoming requests.' });

  db.prepare('INSERT INTO friendships (requester_id, addressee_id, status, created_at) VALUES (?, ?, \'pending\', ?)').run(req.user.id, target.id, Date.now());
  io.to(`user:${target.id}`).emit('social:update', { type: 'friend-request', from: req.user.username });
  res.status(201).json({ success: true, message: `Friend request sent to ${target.username}.` });
});

app.post('/api/friends/respond', requireAuth, (req, res) => {
  const body = req.body || {};
  const requestId = safeInt(body.requestId);
  const action = body.action;
  if (!requestId || !['accept', 'decline'].includes(action)) return res.status(400).json({ error: 'Invalid friend request action.' });

  const row = db.prepare('SELECT * FROM friendships WHERE id = ?').get(requestId);
  if (!row || row.addressee_id !== req.user.id || row.status !== 'pending') {
    return res.status(404).json({ error: 'Friend request not found.' });
  }
  if (action === 'accept') {
    db.prepare("UPDATE friendships SET status = 'accepted' WHERE id = ?").run(requestId);
    io.to(`user:${row.requester_id}`).emit('social:update', { type: 'friend-accepted', from: req.user.username });
    return res.json({ success: true, message: 'Friend request accepted.' });
  }
  db.prepare('DELETE FROM friendships WHERE id = ?').run(requestId);
  io.to(`user:${row.requester_id}`).emit('social:update', { type: 'friend-declined', from: req.user.username });
  return res.json({ success: true, message: 'Friend request declined.' });
});

app.delete('/api/friends/:userId', requireAuth, (req, res) => {
  const otherId = safeInt(req.params.userId);
  if (!otherId || otherId === req.user.id) return res.status(400).json({ error: 'Invalid player.' });
  const info = db.prepare(`
    DELETE FROM friendships
    WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
  `).run(req.user.id, otherId, otherId, req.user.id);
  if (!info.changes) return res.status(404).json({ error: 'No friend request or friendship found.' });
  io.to(`user:${otherId}`).emit('social:update', { type: 'friend-removed', by: req.user.username });
  res.json({ success: true, message: 'Removed.' });
});

/* -------------------------------------------------------------------------- */
/* Daily puzzle API                                                           */
/* -------------------------------------------------------------------------- */

function getLegalMovesMap(chess) {
  const result = {};
  for (const move of chess.moves({ verbose: true })) {
    if (!result[move.from]) result[move.from] = [];
    if (!result[move.from].some((item) => item.to === move.to)) {
      result[move.from].push({ to: move.to, promotion: !!move.promotion, capture: !!move.captured });
    }
  }
  return result;
}

function applyPuzzleLineMove(chess, entry) {
  return chess.move({ from: entry.from, to: entry.to, ...(entry.promotion ? { promotion: entry.promotion } : {}) });
}

function puzzleSolution(puzzle) {
  const chess = new Chess(puzzle.fen);
  const sans = [];
  for (const entry of puzzle.line) sans.push(applyPuzzleLineMove(chess, entry).san);
  return sans;
}

function replayPuzzle(puzzle, playerMovesDone) {
  const chess = new Chess(puzzle.fen);
  let idx = 0;
  let consumed = 0;
  let lastMove = null;
  while (idx < puzzle.line.length) {
    const entry = puzzle.line[idx];
    if (entry.reply) {
      const move = applyPuzzleLineMove(chess, entry);
      lastMove = { from: move.from, to: move.to, san: move.san, color: move.color, reply: true };
      idx += 1;
      continue;
    }
    if (consumed >= playerMovesDone) break;
    const move = applyPuzzleLineMove(chess, entry);
    lastMove = { from: move.from, to: move.to, san: move.san, color: move.color, reply: false };
    consumed += 1;
    idx += 1;
  }
  return { chess, idx, consumed, lastMove };
}

// Sanity-check puzzle definitions at boot so the daily puzzle can never be broken.
(function validatePuzzles() {
  for (const puzzle of PUZZLES) {
    const chess = new Chess(puzzle.fen);
    for (const entry of puzzle.line) applyPuzzleLineMove(chess, entry);
    if (!chess.isCheckmate()) throw new Error(`Puzzle "${puzzle.id}" does not end in checkmate.`);
  }
})();

app.get('/api/puzzles/daily', requireAuth, (req, res) => {
  const today = utcDateKey();
  const puzzle = getDailyPuzzle();
  const chess = new Chess(puzzle.fen);
  const solvedRow = db.prepare('SELECT 1 FROM puzzle_solves WHERE user_id = ? AND puzzle_id = ? AND solved_date = ?').get(req.user.id, puzzle.id, today);
  res.json({
    date: today,
    puzzle: {
      id: puzzle.id,
      title: puzzle.title,
      prompt: puzzle.prompt,
      hint: puzzle.hint,
      fen: puzzle.fen,
      side: chess.turn(),
      step: 0,
      legalMoves: getLegalMovesMap(chess),
      movesToFind: puzzle.line.filter((entry) => !entry.reply).length,
      lastMove: null
    },
    solvedToday: !!solvedRow
  });
});

app.post('/api/puzzles/attempt', requireAuth, (req, res) => {
  const body = req.body || {};
  const today = utcDateKey();
  const puzzle = getDailyPuzzle();
  const step = safeInt(body.step);
  const from = String(body.from || '').toLowerCase();
  const to = String(body.to || '').toLowerCase();
  const promotion = body.promotion ? String(body.promotion).toLowerCase() : null;

  if (body.puzzleId !== puzzle.id || step === null || step < 0) {
    return res.status(400).json({ error: 'This puzzle is no longer today\'s puzzle. Refresh the page.' });
  }
  if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) {
    return res.status(400).json({ error: 'Invalid square.' });
  }
  if (promotion && !['q', 'r', 'b', 'n'].includes(promotion)) {
    return res.status(400).json({ error: 'Invalid promotion piece.' });
  }

  const state = replayPuzzle(puzzle, step);
  if (state.idx >= puzzle.line.length || puzzle.line[state.idx].reply) {
    return res.status(409).json({ error: 'This puzzle has already been solved. Refresh for a new one tomorrow.' });
  }

  const expected = puzzle.line[state.idx];
  const legal = state.chess.moves({ square: from, verbose: true }).filter((move) => move.to === to);
  if (!legal.length) {
    return res.json({ correct: false, message: 'That move is not legal in this position.' });
  }
  const needsPromotion = legal.some((move) => move.promotion);
  if (needsPromotion && !promotion) {
    return res.json({ correct: false, message: 'Choose a promotion piece first.' });
  }
  if (!needsPromotion && promotion) {
    return res.json({ correct: false, message: 'That move is not legal in this position.' });
  }

  let move;
  try {
    move = state.chess.move({ from, to, ...(needsPromotion ? { promotion } : {}) });
  } catch (err) {
    return res.json({ correct: false, message: 'That move is not legal in this position.' });
  }

  const isOneMovePuzzle = puzzle.line.length === 1;
  let accepted;
  if (isOneMovePuzzle) {
    accepted = state.chess.isCheckmate();
  } else {
    accepted = expected.from === from && expected.to === to && (expected.promotion || null) === (move.promotion || null);
  }

  if (!accepted) {
    return res.json({
      correct: false,
      message: isOneMovePuzzle ? 'Not quite - that move does not deliver checkmate. Try again.' : 'Not the winning move. Look for a forcing idea and try again.'
    });
  }

  let nextIdx = state.idx + 1;
  let lastMove = { from: move.from, to: move.to, san: move.san, color: move.color, reply: false };
  let replySan = null;

  if (nextIdx < puzzle.line.length && puzzle.line[nextIdx].reply) {
    const replyEntry = puzzle.line[nextIdx];
    const replyMove = applyPuzzleLineMove(state.chess, replyEntry);
    replySan = replyMove.san;
    lastMove = { from: replyMove.from, to: replyMove.to, san: replyMove.san, color: replyMove.color, reply: true };
    nextIdx += 1;
  }

  const solved = nextIdx >= puzzle.line.length;
  if (solved) {
    db.prepare('INSERT OR IGNORE INTO puzzle_solves (user_id, puzzle_id, solved_date, solved_at) VALUES (?, ?, ?, ?)').run(req.user.id, puzzle.id, today, Date.now());
    return res.json({
      correct: true,
      solved: true,
      message: 'Checkmate! Puzzle solved.',
      fen: state.chess.fen(),
      step: step + 1,
      lastMove,
      legalMoves: {},
      solution: puzzleSolution(puzzle)
    });
  }

  return res.json({
    correct: true,
    solved: false,
    message: replySan ? `Good move! Black replied ${replySan}. Find the next move.` : 'Good move! Keep going.',
    fen: state.chess.fen(),
    step: step + 1,
    lastMove,
    legalMoves: getLegalMovesMap(state.chess)
  });
});

/* -------------------------------------------------------------------------- */
/* Game history API                                                           */
/* -------------------------------------------------------------------------- */

const GAME_SELECT = `
  SELECT g.*,
    wu.username AS white_username, wu.display_name AS white_display_name, wu.avatar AS white_avatar, wu.avatar_color AS white_avatar_color,
    bu.username AS black_username, bu.display_name AS black_display_name, bu.avatar AS black_avatar, bu.avatar_color AS black_avatar_color
  FROM games g
  JOIN users wu ON wu.id = g.white_id
  LEFT JOIN users bu ON bu.id = g.black_id
`;

function gameSummary(row, viewerId) {
  const viewerIsWhite = row.white_id === viewerId;
  const opponent = viewerIsWhite
    ? { username: row.black_username, displayName: row.black_display_name, avatar: row.black_avatar, avatarColor: row.black_avatar_color }
    : { username: row.white_username, displayName: row.white_display_name, avatar: row.white_avatar, avatarColor: row.white_avatar_color };
  let resultForViewer = 'draw';
  if (row.result === 'white' || row.result === 'black') {
    resultForViewer = (row.result === 'white') === viewerIsWhite ? 'win' : 'loss';
  }
  return {
    id: row.id,
    roomCode: row.room_code,
    opponent,
    color: viewerIsWhite ? 'white' : 'black',
    result: resultForViewer,
    gameResult: row.result,
    resultReason: row.result_reason,
    timeControl: row.time_control,
    moveCount: row.move_count,
    durationMs: row.ended_at && row.started_at ? Math.max(0, row.ended_at - row.started_at) : 0,
    playedAt: row.ended_at,
    ratingDelta: viewerIsWhite ? row.white_rating_delta : row.black_rating_delta,
    isPrivate: !!row.is_private
  };
}

function getUserGames(userId, limit = 20, offset = 0) {
  const rows = db.prepare(`
    ${GAME_SELECT}
    WHERE g.status = 'completed' AND (g.white_id = ? OR g.black_id = ?)
    ORDER BY g.ended_at DESC, g.id DESC
    LIMIT ? OFFSET ?
  `).all(userId, userId, limit, offset);
  const total = db.prepare("SELECT COUNT(*) AS count FROM games WHERE status = 'completed' AND (white_id = ? OR black_id = ?)").get(userId, userId).count;
  return { games: rows.map((row) => gameSummary(row, userId)), total };
}

function gameDetail(row, viewerId) {
  const viewerIsWhite = row.white_id === viewerId;
  const viewerIsBlack = row.black_id === viewerId;
  let viewerColor = 'spectator';
  if (viewerIsWhite) viewerColor = 'white';
  else if (viewerIsBlack) viewerColor = 'black';

  let resultForViewer = null;
  if (viewerColor !== 'spectator') {
    resultForViewer = 'draw';
    if (row.result === 'white' || row.result === 'black') {
      resultForViewer = (row.result === 'white') === viewerIsWhite ? 'win' : 'loss';
    }
  }

  return {
    id: row.id,
    roomCode: row.room_code,
    timeControl: row.time_control,
    isPrivate: !!row.is_private,
    status: row.status,
    result: row.result,
    resultReason: row.result_reason,
    resultLabel: resultLabel(row.result, row.result_reason),
    fen: row.fen,
    initialFen: INITIAL_FEN,
    moves: JSON.parse(row.moves_json || '[]'),
    moveCount: row.move_count,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationMs: row.ended_at && row.started_at ? Math.max(0, row.ended_at - row.started_at) : 0,
    white: {
      id: row.white_id,
      username: row.white_username,
      displayName: row.white_display_name,
      avatar: row.white_avatar,
      avatarColor: row.white_avatar_color,
      ratingDelta: row.white_rating_delta
    },
    black: row.black_id ? {
      id: row.black_id,
      username: row.black_username,
      displayName: row.black_display_name,
      avatar: row.black_avatar,
      avatarColor: row.black_avatar_color,
      ratingDelta: row.black_rating_delta
    } : null,
    viewerColor,
    resultForViewer
  };
}

app.get('/api/games/recent', requireAuth, (req, res) => {
  const limit = Math.min(50, Math.max(1, safeInt(req.query.limit) || 20));
  const offset = Math.max(0, safeInt(req.query.offset) || 0);
  res.json(getUserGames(req.user.id, limit, offset));
});

app.get('/api/games/:id', requireAuth, (req, res) => {
  const id = safeInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid game id.' });
  const row = db.prepare(`${GAME_SELECT} WHERE g.id = ?`).get(id);
  if (!row || row.status !== 'completed') return res.status(404).json({ error: 'Game not found.' });
  const isParticipant = row.white_id === req.user.id || row.black_id === req.user.id;
  if (row.is_private && !isParticipant) return res.status(403).json({ error: 'This game is private.' });
  res.json({ game: gameDetail(row, req.user.id) });
});

app.get('/api/dashboard', requireAuth, (req, res) => {
  const user = stmts.userById.get(req.user.id);
  const today = utcDateKey();
  const puzzle = getDailyPuzzle();
  const solved = db.prepare('SELECT 1 FROM puzzle_solves WHERE user_id = ? AND puzzle_id = ? AND solved_date = ?').get(user.id, puzzle.id, today);
  const recentGames = getUserGames(user.id, 8, 0).games;
  const recentPublicRows = db.prepare(`
    ${GAME_SELECT}
    WHERE g.status = 'completed' AND g.is_private = 0
    ORDER BY g.ended_at DESC, g.id DESC
    LIMIT 8
  `).all();
  const recentPublic = recentPublicRows.map((row) => {
    const whiteWon = row.result === 'white';
    return {
      id: row.id,
      roomCode: row.room_code,
      white: { username: row.white_username, displayName: row.white_display_name, avatar: row.white_avatar, avatarColor: row.white_avatar_color },
      black: { username: row.black_username || 'Unknown', displayName: row.black_display_name || 'Unknown', avatar: row.black_avatar || 'knight', avatarColor: row.black_avatar_color || 'slate' },
      result: row.result,
      resultLabel: resultLabel(row.result, row.result_reason),
      winnerName: row.result === 'white' ? (row.white_display_name || row.white_username) : row.result === 'black' ? (row.black_display_name || row.black_username) : null,
      whiteWon,
      timeControl: row.time_control,
      moveCount: row.move_count,
      durationMs: row.ended_at && row.started_at ? Math.max(0, row.ended_at - row.started_at) : 0,
      playedAt: row.ended_at
    };
  });

  res.json({
    stats: statsFromUser(user),
    recentGames,
    recentPublic,
    dailyPuzzle: {
      id: puzzle.id,
      title: puzzle.title,
      prompt: puzzle.prompt,
      fen: puzzle.fen,
      solvedToday: !!solved
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Result labels                                                              */
/* -------------------------------------------------------------------------- */

const REASON_LABELS = {
  checkmate: 'Checkmate',
  timeout: 'Time out',
  resignation: 'Resignation',
  stalemate: 'Stalemate',
  threefold_repetition: 'Threefold repetition',
  insufficient_material: 'Insufficient material',
  fifty_move_rule: 'Fifty-move rule',
  agreement: 'Draw by agreement',
  draw: 'Draw'
};

function resultLabel(result, reason) {
  const reasonText = REASON_LABELS[reason] || 'Game over';
  if (result === 'draw') return `Draw - ${reasonText}`;
  if (result === 'white') return `White wins - ${reasonText}`;
  if (result === 'black') return `Black wins - ${reasonText}`;
  return reasonText;
}

/* -------------------------------------------------------------------------- */
/* Real-time multiplayer state                                                */
/* -------------------------------------------------------------------------- */

const games = new Map();               // roomCode -> game object
const activeGameByUser = new Map();    // userId -> roomCode (waiting or active)
const queues = new Map(TIME_CONTROLS.map((tc) => [tc, []])); // timeControl -> [{socketId,userId,rating,joinedAt}]
const presence = new Map();            // userId -> Set(socketIds)
const challengeByHost = new Map();     // userId -> roomCode
const challengeByInvitee = new Map();  // userId -> roomCode
let lobbyUpdateTimer = null;

function gameRoom(roomCode) {
  return `game:${roomCode}`;
}

function isOnline(userId) {
  return presence.has(userId) && presence.get(userId).size > 0;
}

function getOrLoadGame(roomCode) {
  if (games.has(roomCode)) return games.get(roomCode);
  const row = stmts.gameByRoom.get(roomCode);
  if (!row) return null;
  if (row.status !== 'active') {
    if (row.status === 'completed') return hydrateGame(row);
    return null;
  }
  return hydrateGame(row);
}

function buildPlayerFromRow(row, timeMs) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatar: row.avatar,
    avatarColor: row.avatar_color,
    rating: row.rating,
    timeMs,
    socketIds: new Set(),
    connected: false
  };
}

function hydrateGame(row) {
  const chess = new Chess();
  let moves = [];
  try { moves = JSON.parse(row.moves_json || '[]'); } catch (err) { moves = []; }
  for (const move of moves) {
    try {
      chess.move({ from: move.from, to: move.to, ...(move.promotion ? { promotion: move.promotion } : {}) });
    } catch (err) {
      console.error(`Failed to replay move in room ${row.room_code}:`, err.message);
    }
  }
  const whiteRow = stmts.userById.get(row.white_id);
  const blackRow = row.black_id ? stmts.userById.get(row.black_id) : null;
  if (!whiteRow) return null;

  const game = {
    roomCode: row.room_code,
    dbId: row.id,
    timeControl: row.time_control,
    initialMs: row.time_control * 60 * 1000,
    isPrivate: !!row.is_private,
    status: row.status,
    result: row.result,
    resultReason: row.result_reason,
    chess,
    moves,
    white: buildPlayerFromRow(whiteRow, row.white_time_ms),
    black: blackRow ? buildPlayerFromRow(blackRow, row.black_time_ms) : null,
    clockStarted: row.status === 'active' && !!row.started_at,
    startedAt: row.started_at,
    lastMoveAt: row.last_move_at,
    endedAt: row.ended_at,
    createdAt: row.created_at,
    drawOfferBy: null,
    challenge: null,
    ratingDeltas: { white: row.white_rating_delta || 0, black: row.black_rating_delta || 0 }
  };
  games.set(game.roomCode, game);
  return game;
}

function restoreActiveGames() {
  const rows = db.prepare("SELECT * FROM games WHERE status = 'active' ORDER BY id ASC").all();
  for (const row of rows) {
    const game = hydrateGame(row);
    if (!game) continue;
    activeGameByUser.set(game.white.id, game.roomCode);
    if (game.black) activeGameByUser.set(game.black.id, game.roomCode);
  }
  if (rows.length) console.log(`Restored ${rows.length} active game(s) from the database.`);
}

function generateRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i++) code += alphabet[bytes[i] % alphabet.length];
    if (!games.has(code) && !stmts.gameByRoom.get(code)) return code;
  }
  throw new Error('Could not generate a unique room code.');
}

function persistNewActiveGame(game) {
  const info = stmts.insertGame.run(
    game.roomCode,
    game.white.id,
    game.black.id,
    game.timeControl,
    game.isPrivate ? 1 : 0,
    game.status,
    game.result || null,
    game.resultReason || null,
    game.chess.fen(),
    game.chess.turn(),
    JSON.stringify(game.moves),
    game.white.timeMs,
    game.black.timeMs,
    game.moves.length,
    game.startedAt || null,
    game.lastMoveAt || null,
    game.endedAt || null,
    game.createdAt
  );
  game.dbId = Number(info.lastInsertRowid);
}

function persistGame(game) {
  if (!game.dbId) return;
  db.prepare(`
    UPDATE games SET
      black_id = ?, status = ?, result = ?, result_reason = ?, fen = ?, turn = ?, moves_json = ?,
      white_time_ms = ?, black_time_ms = ?, white_rating_delta = ?, black_rating_delta = ?,
      move_count = ?, started_at = ?, last_move_at = ?, ended_at = ?
    WHERE id = ?
  `).run(
    game.black ? game.black.id : null,
    game.status,
    game.result || null,
    game.resultReason || null,
    game.chess.fen(),
    game.chess.turn(),
    JSON.stringify(game.moves),
    game.white.timeMs,
    game.black ? game.black.timeMs : game.initialMs,
    game.ratingDeltas ? game.ratingDeltas.white : 0,
    game.ratingDeltas ? game.ratingDeltas.black : 0,
    game.moves.length,
    game.startedAt || null,
    game.lastMoveAt || null,
    game.endedAt || null,
    game.dbId
  );
}

function effectiveClocks(game, now = Date.now()) {
  let whiteMs = game.white ? game.white.timeMs : game.initialMs;
  let blackMs = game.black ? game.black.timeMs : game.initialMs;
  if (game.status === 'active' && game.clockStarted && game.lastMoveAt) {
    const elapsed = Math.max(0, now - game.lastMoveAt);
    if (game.chess.turn() === 'w') whiteMs = Math.max(0, whiteMs - elapsed);
    else blackMs = Math.max(0, blackMs - elapsed);
  }
  return { whiteMs, blackMs };
}

function findKingSquare(chess, color) {
  const board = chess.board();
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const piece = board[row][col];
      if (piece && piece.type === 'k' && piece.color === color) {
        return 'abcdefgh'[col] + (8 - row);
      }
    }
  }
  return null;
}

function playerState(player, ms) {
  return {
    id: player.id,
    username: player.username,
    displayName: player.displayName,
    avatar: player.avatar,
    avatarColor: player.avatarColor,
    rating: player.rating,
    connected: !!player.connected,
    timeMs: ms
  };
}

function getGameState(game) {
  const now = Date.now();
  const clocks = effectiveClocks(game, now);
  const inCheck = game.chess.inCheck();
  const turn = game.chess.turn();
  const checkSquare = inCheck ? findKingSquare(game.chess, turn) : null;
  const last = game.moves.length ? game.moves[game.moves.length - 1] : null;
  const canPlay = game.status === 'active' && game.clockStarted;
  return {
    roomCode: game.roomCode,
    status: game.status,
    timeControl: game.timeControl,
    isPrivate: game.isPrivate,
    white: playerState(game.white, clocks.whiteMs),
    black: game.black ? playerState(game.black, clocks.blackMs) : null,
    whiteMs: clocks.whiteMs,
    blackMs: clocks.blackMs,
    fen: game.chess.fen(),
    turn,
    moveCount: game.moves.length,
    moves: game.moves,
    lastMove: last ? {
      from: last.from,
      to: last.to,
      san: last.san,
      color: last.color,
      captured: !!last.captured,
      promotion: last.promotion || null
    } : null,
    inCheck,
    checkSquare,
    legalMoves: canPlay ? getLegalMovesMap(game.chess) : {},
    drawOfferBy: game.drawOfferBy,
    result: game.result,
    resultReason: game.resultReason,
    resultLabel: resultLabel(game.result, game.resultReason),
    clockStarted: game.clockStarted,
    startedAt: game.startedAt,
    endedAt: game.endedAt,
    serverTime: now,
    ratingDeltas: game.ratingDeltas || { white: 0, black: 0 }
  };
}

function emitGameState(game) {
  io.to(gameRoom(game.roomCode)).emit('game:state', getGameState(game));
}

function emitClock(game) {
  if (game.status !== 'active' || !game.clockStarted) return;
  const now = Date.now();
  const clocks = effectiveClocks(game, now);
  io.to(gameRoom(game.roomCode)).emit('game:clock', {
    roomCode: game.roomCode,
    whiteMs: clocks.whiteMs,
    blackMs: clocks.blackMs,
    turn: game.chess.turn(),
    serverTime: now
  });
}

function buildLobbyPayload() {
  const onlineIds = Array.from(presence.keys());
  let players = [];
  if (onlineIds.length) {
    const placeholders = onlineIds.map(() => '?').join(',');
    players = db.prepare(`
      SELECT id, username, display_name, avatar, avatar_color, rating FROM users WHERE id IN (${placeholders})
    `).all(...onlineIds).map((row) => ({
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      avatar: row.avatar,
      avatarColor: row.avatar_color,
      rating: row.rating
    }));
    players.sort((a, b) => b.rating - a.rating || a.username.localeCompare(b.username));
  }

  const now = Date.now();
  const liveGames = [];
  for (const game of games.values()) {
    if (game.status === 'active' && !game.isPrivate && game.white && game.black) {
      const clocks = effectiveClocks(game, now);
      liveGames.push({
        roomCode: game.roomCode,
        timeControl: game.timeControl,
        moveCount: game.moves.length,
        clockStarted: game.clockStarted,
        startedAt: game.startedAt,
        turn: game.chess.turn(),
        whiteMs: clocks.whiteMs,
        blackMs: clocks.blackMs,
        white: { username: game.white.username, displayName: game.white.displayName, avatar: game.white.avatar, avatarColor: game.white.avatarColor, rating: game.white.rating },
        black: { username: game.black.username, displayName: game.black.displayName, avatar: game.black.avatar, avatarColor: game.black.avatarColor, rating: game.black.rating }
      });
    }
  }
  liveGames.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  return { onlineCount: onlineIds.length, players, liveGames, serverTime: now };
}

function scheduleLobbyUpdate() {
  if (lobbyUpdateTimer) return;
  lobbyUpdateTimer = setTimeout(() => {
    lobbyUpdateTimer = null;
    io.to('lobby').emit('lobby:update', buildLobbyPayload());
  }, 60);
}

function clearQueueForUser(userId, reason = 'cancelled') {
  const socketsToNotify = [];
  for (const tc of TIME_CONTROLS) {
    const queue = queues.get(tc);
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].userId === userId) {
        socketsToNotify.push(queue[i].socketId);
        queue.splice(i, 1);
      }
    }
  }
  for (const socketId of new Set(socketsToNotify)) {
    io.to(socketId).emit('matchmaking:cancelled', { reason });
  }
}

function removeQueueBySocket(socketId) {
  for (const tc of TIME_CONTROLS) {
    const queue = queues.get(tc);
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].socketId === socketId) queue.splice(i, 1);
  }
}

function removeUserFromQueuesSilently(userId) {
  for (const tc of TIME_CONTROLS) {
    const queue = queues.get(tc);
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].userId === userId) queue.splice(i, 1);
  }
}

function startClockIfReady(game) {
  if (game.status !== 'active' || game.clockStarted) return false;
  if (!game.white || !game.black || !game.white.connected || !game.black.connected) return false;
  const now = Date.now();
  game.clockStarted = true;
  game.startedAt = now;
  game.lastMoveAt = now;
  try { persistGame(game); } catch (err) { console.error('Failed to persist clock start:', err.message); }
  scheduleLobbyUpdate();
  return true;
}

function clearChallenge(game, notify = false, reason = 'expired') {
  if (!game.challenge) return;
  clearTimeout(game.challenge.timer);
  challengeByInvitee.delete(game.challenge.toUserId);
  challengeByHost.delete(game.white.id);
  const targetId = game.challenge.toUserId;
  game.challenge = null;
  if (notify) {
    io.to(`user:${game.white.id}`).emit('challenge:closed', { roomCode: game.roomCode, reason });
    io.to(`user:${targetId}`).emit('challenge:closed', { roomCode: game.roomCode, reason });
  }
}

function disposeWaitingGame(game) {
  if (game.challenge) clearChallenge(game, false);
  if (game.white) activeGameByUser.delete(game.white.id);
  games.delete(game.roomCode);
}

function expireChallenge(game, reason = 'expired') {
  if (!game || game.status !== 'waiting' || !game.challenge) return;
  clearChallenge(game, true, reason);
  disposeWaitingGame(game);
}

function expireChallengesForUser(userId) {
  const hosted = challengeByHost.get(userId);
  if (hosted) {
    const game = games.get(hosted);
    if (game) expireChallenge(game, 'cancelled');
  }
  const invited = challengeByInvitee.get(userId);
  if (invited) {
    const game = games.get(invited);
    if (game) expireChallenge(game, 'expired');
  }
}

function abortWaitingGame(game, reason = 'cancelled') {
  if (!game || game.status !== 'waiting') return;
  const hadChallenge = !!game.challenge;
  if (hadChallenge) clearChallenge(game, true, reason);
  game.status = 'aborted';
  if (game.white) activeGameByUser.delete(game.white.id);
  games.delete(game.roomCode);
  io.to(gameRoom(game.roomCode)).emit('game:cancelled', { roomCode: game.roomCode, reason });
}

function cancelWaitingOwnedGame(userId) {
  const existingCode = activeGameByUser.get(userId);
  if (!existingCode) return null;
  const existing = games.get(existingCode);
  if (!existing) {
    activeGameByUser.delete(userId);
    return null;
  }
  if (existing.status === 'waiting') {
    abortWaitingGame(existing, 'replaced');
    return null;
  }
  return existing;
}

function createPrivateRoom(hostUser, timeControl, challengeTargetId = null) {
  const now = Date.now();
  const hostRow = stmts.userById.get(hostUser.id);
  if (!hostRow) throw new Error('Player account not found.');
  const initialMs = timeControl * 60 * 1000;
  const roomCode = generateRoomCode();
  const game = {
    roomCode,
    dbId: null,
    timeControl,
    initialMs,
    isPrivate: true,
    status: 'waiting',
    result: null,
    resultReason: null,
    chess: new Chess(),
    moves: [],
    white: buildPlayerFromRow(hostRow, initialMs),
    black: null,
    clockStarted: false,
    startedAt: null,
    lastMoveAt: null,
    endedAt: null,
    createdAt: now,
    drawOfferBy: null,
    challenge: null,
    ratingDeltas: { white: 0, black: 0 }
  };
  games.set(roomCode, game);
  activeGameByUser.set(hostRow.id, roomCode);

  if (challengeTargetId) {
    game.challenge = { toUserId: challengeTargetId, expiresAt: now + 30000, timer: null };
    challengeByHost.set(hostRow.id, roomCode);
    challengeByInvitee.set(challengeTargetId, roomCode);
    game.challenge.timer = setTimeout(() => expireChallenge(game, 'expired'), 30000);
  }
  return game;
}

function createRandomGame(userAId, userBId, timeControl) {
  const now = Date.now();
  const rowA = stmts.userById.get(userAId);
  const rowB = stmts.userById.get(userBId);
  if (!rowA || !rowB) throw new Error('Player account not found.');
  const initialMs = timeControl * 60 * 1000;
  const userAIsWhite = Math.random() < 0.5;
  const whiteRow = userAIsWhite ? rowA : rowB;
  const blackRow = userAIsWhite ? rowB : rowA;

  const game = {
    roomCode: generateRoomCode(),
    dbId: null,
    timeControl,
    initialMs,
    isPrivate: false,
    status: 'active',
    result: null,
    resultReason: null,
    chess: new Chess(),
    moves: [],
    white: buildPlayerFromRow(whiteRow, initialMs),
    black: buildPlayerFromRow(blackRow, initialMs),
    clockStarted: false,
    startedAt: null,
    lastMoveAt: null,
    endedAt: null,
    createdAt: now,
    drawOfferBy: null,
    challenge: null,
    ratingDeltas: { white: 0, black: 0 }
  };
  games.set(game.roomCode, game);
  activeGameByUser.set(whiteRow.id, game.roomCode);
  activeGameByUser.set(blackRow.id, game.roomCode);
  persistNewActiveGame(game);
  scheduleLobbyUpdate();
  return game;
}

/* -------------------------------------------------------------------------- */
/* Finishing games & ratings                                                  */
/* -------------------------------------------------------------------------- */

function finishGame(game, result, reason) {
  if (!game || game.status !== 'active') return false;
  const now = Date.now();

  if (game.clockStarted) {
    const clocks = effectiveClocks(game, now);
    game.white.timeMs = clocks.whiteMs;
    game.black.timeMs = clocks.blackMs;
  }

  game.status = 'completed';
  game.result = result;
  game.resultReason = reason;
  game.endedAt = now;
  if (!game.startedAt) game.startedAt = now;
  game.clockStarted = false;
  game.drawOfferBy = null;
  if (game.challenge) clearChallenge(game, false);
  activeGameByUser.delete(game.white.id);
  if (game.black) activeGameByUser.delete(game.black.id);

  try {
    persistFinishedGameAndRatings(game);
  } catch (err) {
    console.error('Failed to persist finished game:', err);
    try { persistGame(game); } catch (inner) { console.error('Fallback persist failed:', inner.message); }
  }

  io.to(gameRoom(game.roomCode)).emit('game:state', getGameState(game));
  scheduleLobbyUpdate();
  return true;
}

function persistFinishedGameAndRatings(game) {
  const transaction = db.transaction(() => {
    const whiteRow = db.prepare('SELECT id, rating, highest_rating FROM users WHERE id = ?').get(game.white.id);
    const blackRow = db.prepare('SELECT id, rating, highest_rating FROM users WHERE id = ?').get(game.black.id);
    if (!whiteRow || !blackRow) throw new Error('Player rows missing while finishing game.');

    let scoreWhite = 0.5;
    if (game.result === 'white') scoreWhite = 1;
    else if (game.result === 'black') scoreWhite = 0;

    const expectedWhite = 1 / (1 + Math.pow(10, (blackRow.rating - whiteRow.rating) / 400));
    const expectedBlack = 1 - expectedWhite;
    const newWhiteRating = Math.max(100, Math.round(whiteRow.rating + ELO_K * (scoreWhite - expectedWhite)));
    const newBlackRating = Math.max(100, Math.round(blackRow.rating + ELO_K * ((1 - scoreWhite) - expectedBlack)));
    const whiteDelta = newWhiteRating - whiteRow.rating;
    const blackDelta = newBlackRating - blackRow.rating;

    const updateUser = db.prepare(`
      UPDATE users SET rating = ?, highest_rating = MAX(highest_rating, ?),
        games_played = games_played + 1, wins = wins + ?, losses = losses + ?, draws = draws + ?
      WHERE id = ?
    `);
    const whiteWon = scoreWhite === 1 ? 1 : 0;
    const whiteLost = scoreWhite === 0 ? 1 : 0;
    const whiteDrew = scoreWhite === 0.5 ? 1 : 0;
    updateUser.run(newWhiteRating, newWhiteRating, whiteWon, whiteLost, whiteDrew, whiteRow.id);
    // Black's perspective: a white win is a black loss, a white loss is a black win, draws are shared.
    updateUser.run(newBlackRating, newBlackRating, whiteLost, whiteWon, whiteDrew, blackRow.id);

    game.white.rating = newWhiteRating;
    game.black.rating = newBlackRating;
    game.ratingDeltas = { white: whiteDelta, black: blackDelta };

    persistGame(game);
  });
  transaction();
}

function detectGameEndAfterMove(game, moverColor) {
  if (game.chess.isCheckmate()) {
    finishGame(game, moverColor, 'checkmate');
    return true;
  }
  if (game.chess.isStalemate()) {
    finishGame(game, 'draw', 'stalemate');
    return true;
  }
  if (game.chess.isInsufficientMaterial()) {
    finishGame(game, 'draw', 'insufficient_material');
    return true;
  }
  if (game.chess.isThreefoldRepetition()) {
    finishGame(game, 'draw', 'threefold_repetition');
    return true;
  }
  if (game.chess.isDrawByFiftyMoves()) {
    finishGame(game, 'draw', 'fifty_move_rule');
    return true;
  }
  if (game.chess.isDraw()) {
    finishGame(game, 'draw', 'draw');
    return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Socket.IO authentication and presence                                      */
/* -------------------------------------------------------------------------- */

io.engine.use(sessionMiddleware);

io.use((socket, next) => {
  const sess = socket.request.session;
  if (!sess || !sess.userId) return next(new Error('Unauthorized'));
  const user = stmts.userById.get(sess.userId);
  if (!user) return next(new Error('Unauthorized'));
  socket.user = user;
  return next();
});

function safeAck(ack) {
  return typeof ack === 'function' ? ack : () => {};
}

io.on('connection', (socket) => {
  const user = socket.user;
  const userId = user.id;
  const ack = safeAck;

  socket.join('lobby');
  socket.join(`user:${userId}`);

  if (!presence.has(userId)) presence.set(userId, new Set());
  presence.get(userId).add(socket.id);

  socket.emit('lobby:update', buildLobbyPayload());
  scheduleLobbyUpdate();

  /* ------------------------------ Matchmaking ----------------------------- */

  socket.on('matchmaking:join', (payload, callback) => {
    const reply = safeAck(callback);
    try {
      const tc = safeInt(payload && payload.timeControl);
      if (!TIME_CONTROLS.includes(tc)) return reply({ ok: false, error: 'Choose a valid time control.' });

      const existing = activeGameByUser.get(userId);
      if (existing) {
        const existingGame = games.get(existing);
        if (existingGame && existingGame.status === 'active') {
          return reply({ ok: false, error: 'You are already in an active game. Finish it before starting another.' });
        }
        if (existingGame && existingGame.status === 'waiting') {
          abortWaitingGame(existingGame, 'replaced');
        } else {
          activeGameByUser.delete(userId);
        }
      }

      clearQueueForUser(userId, 'restarted');
      const queue = queues.get(tc);
      let opponentIndex = queue.findIndex((entry) => entry.userId !== userId && isOnline(entry.userId));
      if (opponentIndex === -1) {
        queue.push({ socketId: socket.id, userId, rating: user.rating, joinedAt: Date.now() });
        return reply({ ok: true, searching: true, timeControl: tc });
      }

      const opponentEntry = queue.splice(opponentIndex, 1)[0];
      const game = createRandomGame(userId, opponentEntry.userId, tc);

      // Remove any stale queue entries these two players may have in other pools.
      removeUserFromQueuesSilently(userId);
      removeUserFromQueuesSilently(opponentEntry.userId);

      io.to(opponentEntry.socketId).emit('game:matched', { roomCode: game.roomCode, timeControl: tc });
      io.to(socket.id).emit('game:matched', { roomCode: game.roomCode, timeControl: tc });
      return reply({ ok: true, matched: true, roomCode: game.roomCode });
    } catch (err) {
      console.error('matchmaking:join failed:', err);
      return reply({ ok: false, error: 'Could not start matchmaking. Please try again.' });
    }
  });

  socket.on('matchmaking:cancel', (payload, callback) => {
    removeQueueBySocket(socket.id);
    safeAck(callback)({ ok: true });
  });

  /* ------------------------------ Private rooms --------------------------- */

  socket.on('private:create', (payload, callback) => {
    const reply = safeAck(callback);
    try {
      const tc = safeInt(payload && payload.timeControl);
      if (!TIME_CONTROLS.includes(tc)) return reply({ ok: false, error: 'Choose a valid time control.' });

      const existing = activeGameByUser.get(userId);
      if (existing) {
        const existingGame = games.get(existing);
        if (existingGame && existingGame.status === 'active') {
          return reply({ ok: false, error: 'You are already in an active game.' });
        }
        if (existingGame) abortWaitingGame(existingGame, 'replaced');
        else activeGameByUser.delete(userId);
      }
      clearQueueForUser(userId, 'creating a private game');

      const game = createPrivateRoom(user, tc);
      return reply({ ok: true, roomCode: game.roomCode, color: 'white' });
    } catch (err) {
      console.error('private:create failed:', err);
      return reply({ ok: false, error: 'Could not create a private room.' });
    }
  });

  /* ------------------------------ Friend challenges ----------------------- */

  socket.on('challenge:send', (payload, callback) => {
    const reply = safeAck(callback);
    try {
      const friendId = safeInt(payload && payload.friendId);
      const tc = safeInt(payload && payload.timeControl);
      if (!friendId || !TIME_CONTROLS.includes(tc)) return reply({ ok: false, error: 'Choose a valid friend and time control.' });
      if (friendId === userId) return reply({ ok: false, error: 'You cannot challenge yourself.' });

      const friendship = db.prepare(`
        SELECT id FROM friendships
        WHERE status = 'accepted' AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?))
      `).get(userId, friendId, friendId, userId);
      if (!friendship) return reply({ ok: false, error: 'You can only challenge accepted friends.' });

      const friend = stmts.userById.get(friendId);
      if (!friend) return reply({ ok: false, error: 'Player not found.' });
      if (!isOnline(friendId)) return reply({ ok: false, error: `${friend.username} is offline right now.` });
      if (activeGameByUser.has(friendId)) return reply({ ok: false, error: `${friend.username} is currently busy in a game.` });

      const existing = activeGameByUser.get(userId);
      if (existing) {
        const existingGame = games.get(existing);
        if (existingGame && existingGame.status === 'active') return reply({ ok: false, error: 'You are already in an active game.' });
        if (existingGame) abortWaitingGame(existingGame, 'replaced');
        else activeGameByUser.delete(userId);
      }
      clearQueueForUser(userId, 'sending a challenge');

      if (challengeByHost.has(userId)) {
        const old = games.get(challengeByHost.get(userId));
        if (old) expireChallenge(old, 'replaced');
      }
      if (challengeByInvitee.has(friendId)) {
        const old = games.get(challengeByInvitee.get(friendId));
        if (old) expireChallenge(old, 'replaced');
      }

      const game = createPrivateRoom(user, tc, friendId);
      io.to(`user:${friendId}`).emit('challenge:incoming', {
        roomCode: game.roomCode,
        timeControl: tc,
        from: {
          id: user.id,
          username: user.username,
          displayName: user.display_name,
          avatar: user.avatar,
          avatarColor: user.avatar_color,
          rating: user.rating
        },
        expiresAt: game.challenge.expiresAt
      });
      return reply({ ok: true, roomCode: game.roomCode, friend: { username: friend.username, displayName: friend.display_name } });
    } catch (err) {
      console.error('challenge:send failed:', err);
      return reply({ ok: false, error: 'Could not send the challenge.' });
    }
  });

  socket.on('challenge:respond', (payload, callback) => {
    const reply = safeAck(callback);
    try {
      const roomCode = normalizeRoomCode(payload && payload.roomCode);
      const accept = !!(payload && payload.accept);
      const game = games.get(roomCode);
      if (!game || game.status !== 'waiting' || !game.challenge || game.challenge.toUserId !== userId) {
        return reply({ ok: false, error: 'This challenge is no longer available.' });
      }
      const hostId = game.white.id;

      if (!accept) {
        clearChallenge(game, false);
        disposeWaitingGame(game);
        io.to(`user:${hostId}`).emit('challenge:declined', { roomCode, by: user.username });
        return reply({ ok: true, declined: true });
      }

      const existing = activeGameByUser.get(userId);
      if (existing) {
        const existingGame = games.get(existing);
        if (existingGame && existingGame.status === 'active') return reply({ ok: false, error: 'You are already in an active game.' });
        if (existingGame) abortWaitingGame(existingGame, 'replaced');
        else activeGameByUser.delete(userId);
      }
      clearQueueForUser(userId, 'accepting a challenge');

      const friendRow = stmts.userById.get(userId);
      if (!friendRow) return reply({ ok: false, error: 'Account not found.' });

      const now = Date.now();
      clearChallenge(game, false);
      game.black = buildPlayerFromRow(friendRow, game.initialMs);
      game.status = 'active';
      game.createdAt = game.createdAt || now;
      activeGameByUser.set(userId, roomCode);
      persistNewActiveGame(game);
      scheduleLobbyUpdate();

      io.to(`user:${hostId}`).emit('challenge:accepted', { roomCode });
      return reply({ ok: true, accepted: true, roomCode });
    } catch (err) {
      console.error('challenge:respond failed:', err);
      return reply({ ok: false, error: 'Could not respond to the challenge.' });
    }
  });

  socket.on('challenge:cancel', (payload, callback) => {
    const reply = safeAck(callback);
    const roomCode = normalizeRoomCode(payload && payload.roomCode);
    const game = games.get(roomCode);
    if (!game || game.status !== 'waiting' || !game.challenge || game.white.id !== userId) {
      return reply({ ok: false, error: 'Challenge not found.' });
    }
    expireChallenge(game, 'cancelled');
    return reply({ ok: true });
  });

  /* ------------------------------ Game lifecycle -------------------------- */

  socket.on('game:join', (payload, callback) => {
    const reply = safeAck(callback);
    try {
      const roomCode = normalizeRoomCode(payload && payload.roomCode);
      if (!/^[A-Z0-9]{4,10}$/.test(roomCode)) return reply({ ok: false, error: 'Enter a valid room code.' });

      const game = getOrLoadGame(roomCode);
      if (!game) return reply({ ok: false, error: 'Room not found. Check the code and try again.' });

      // Leaving any previous game room this socket was associated with.
      if (socket.data.gameRoom && socket.data.gameRoom !== roomCode) {
        leaveGameRoom(socket, socket.data.gameRoom);
      }

      let color = 'spectator';

      if (game.status === 'completed') {
        if (game.white.id === userId) color = 'white';
        else if (game.black && game.black.id === userId) color = 'black';
        else if (game.isPrivate) return reply({ ok: false, error: 'This private game is only visible to its players.' });
        socket.join(gameRoom(roomCode));
        socket.data.gameRoom = roomCode;
        socket.data.gameColor = color;
        return reply({ ok: true, color, state: getGameState(game) });
      }

      if (game.status === 'waiting') {
        if (game.white.id === userId) {
          color = 'white';
        } else if (game.black) {
          return reply({ ok: false, error: 'This room is already full.' });
        } else {
          if (game.challenge && game.challenge.toUserId !== userId) {
            return reply({ ok: false, error: 'This private room is reserved for the invited player.' });
          }
          const existing = activeGameByUser.get(userId);
          if (existing && existing !== roomCode) {
            const existingGame = games.get(existing);
            if (existingGame && existingGame.status === 'active') return reply({ ok: false, error: 'You are already in an active game.' });
            if (existingGame) abortWaitingGame(existingGame, 'replaced');
            else activeGameByUser.delete(userId);
          }
          clearQueueForUser(userId, 'joined a private game');
          const friendRow = stmts.userById.get(userId);
          if (!friendRow) return reply({ ok: false, error: 'Account not found.' });
          clearChallenge(game, false);
          game.black = buildPlayerFromRow(friendRow, game.initialMs);
          game.status = 'active';
          activeGameByUser.set(userId, roomCode);
          persistNewActiveGame(game);
          scheduleLobbyUpdate();
          color = 'black';
        }
      } else if (game.status === 'active') {
        if (game.white.id === userId) color = 'white';
        else if (game.black && game.black.id === userId) color = 'black';
        else if (!game.isPrivate) color = 'spectator';
        else return reply({ ok: false, error: 'This is a private game.' });
      } else {
        return reply({ ok: false, error: 'This game is no longer available.' });
      }

      const player = color === 'white' ? game.white : color === 'black' ? game.black : null;
      if (player) {
        player.socketIds.add(socket.id);
        player.connected = player.socketIds.size > 0;
      }
      socket.join(gameRoom(roomCode));
      socket.data.gameRoom = roomCode;
      socket.data.gameColor = color;

      startClockIfReady(game);
      const state = getGameState(game);
      socket.to(gameRoom(roomCode)).emit('game:state', state);
      scheduleLobbyUpdate();
      return reply({ ok: true, color, state });
    } catch (err) {
      console.error('game:join failed:', err);
      return reply({ ok: false, error: 'Could not join the game.' });
    }
  });

  socket.on('game:move', (payload, callback) => {
    const reply = safeAck(callback);
    try {
      const roomCode = normalizeRoomCode(payload && payload.roomCode);
      const game = games.get(roomCode);
      if (!game) return reply({ ok: false, error: 'Game not found.' });
      if (socket.data.gameRoom !== roomCode) return reply({ ok: false, error: 'You are not in this game.' });

      const color = socket.data.gameColor;
      if (color !== 'white' && color !== 'black') return reply({ ok: false, error: 'Spectators cannot make moves.' });
      const player = game[color];
      if (!player || player.id !== userId) return reply({ ok: false, error: 'You are not a player in this game.' });
      if (game.status !== 'active') return reply({ ok: false, error: 'This game is not active.' });
      if (!game.clockStarted) return reply({ ok: false, error: 'The game has not started yet. Waiting for both players.' });
      if (game.chess.turn() !== color[0]) return reply({ ok: false, error: 'It is not your turn.' });

      const from = String((payload && payload.from) || '').toLowerCase();
      const to = String((payload && payload.to) || '').toLowerCase();
      let promotion = payload && payload.promotion ? String(payload.promotion).toLowerCase() : null;
      if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) return reply({ ok: false, error: 'Invalid move squares.' });

      const legalMoves = game.chess.moves({ square: from, verbose: true }).filter((move) => move.to === to);
      if (!legalMoves.length) return reply({ ok: false, error: 'Illegal move.' });
      const needsPromotion = legalMoves.some((move) => move.promotion);
      if (needsPromotion) {
        if (!promotion || !['q', 'r', 'b', 'n'].includes(promotion)) return reply({ ok: false, error: 'Choose a promotion piece (queen, rook, bishop or knight).' });
        if (!legalMoves.some((move) => move.promotion === promotion)) return reply({ ok: false, error: 'Illegal promotion.' });
      } else {
        promotion = null;
      }

      const now = Date.now();
      const elapsed = Math.max(0, now - game.lastMoveAt);
      const remaining = player.timeMs - elapsed;
      if (remaining <= 0) {
        player.timeMs = 0;
        finishGame(game, otherColor(color), 'timeout');
        return reply({ ok: false, error: 'Your time expired.' });
      }

      let move;
      try {
        move = game.chess.move({ from, to, ...(promotion ? { promotion } : {}) });
      } catch (err) {
        return reply({ ok: false, error: 'Illegal move.' });
      }

      player.timeMs = remaining;
      game.lastMoveAt = now;
      game.drawOfferBy = null;

      const lastClock = { white: game.white.timeMs, black: game.black.timeMs };
      game.moves.push({
        from: move.from,
        to: move.to,
        promotion: move.promotion || null,
        san: move.san,
        color: move.color,
        captured: !!move.captured,
        flags: move.flags || '',
        fen: game.chess.fen(),
        clockW: lastClock.white,
        clockB: lastClock.black
      });

      const ended = detectGameEndAfterMove(game, color);
      if (!ended) {
        try { persistGame(game); } catch (err) { console.error('Failed to persist move:', err.message); }
        const state = getGameState(game);
        io.to(gameRoom(roomCode)).emit('game:state', state);
        scheduleLobbyUpdate();
      }
      return reply({ ok: true, gameOver: ended });
    } catch (err) {
      console.error('game:move failed:', err);
      return reply({ ok: false, error: 'Could not process the move.' });
    }
  });

  socket.on('game:resign', (payload, callback) => {
    const reply = safeAck(callback);
    const roomCode = normalizeRoomCode(payload && payload.roomCode);
    const game = games.get(roomCode);
    if (!game || socket.data.gameRoom !== roomCode) return reply({ ok: false, error: 'Game not found.' });
    const color = socket.data.gameColor;
    if (color !== 'white' && color !== 'black') return reply({ ok: false, error: 'Spectators cannot resign a game.' });
    if (!game[color] || game[color].id !== userId) return reply({ ok: false, error: 'You are not a player in this game.' });
    if (game.status !== 'active') return reply({ ok: false, error: 'This game is not active.' });
    finishGame(game, otherColor(color), 'resignation');
    return reply({ ok: true });
  });

  socket.on('game:cancel', (payload, callback) => {
    const reply = safeAck(callback);
    const roomCode = normalizeRoomCode(payload && payload.roomCode);
    const game = games.get(roomCode);
    if (!game || game.status !== 'waiting') return reply({ ok: false, error: 'Only a waiting room can be cancelled.' });
    if (game.white.id !== userId) return reply({ ok: false, error: 'Only the room host can cancel it.' });
    abortWaitingGame(game, 'host-cancelled');
    return reply({ ok: true });
  });

  socket.on('game:draw:offer', (payload, callback) => {
    const reply = safeAck(callback);
    const roomCode = normalizeRoomCode(payload && payload.roomCode);
    const game = games.get(roomCode);
    if (!game || socket.data.gameRoom !== roomCode) return reply({ ok: false, error: 'Game not found.' });
    const color = socket.data.gameColor;
    if (color !== 'white' && color !== 'black') return reply({ ok: false, error: 'Spectators cannot offer a draw.' });
    if (!game[color] || game[color].id !== userId) return reply({ ok: false, error: 'You are not a player in this game.' });
    if (game.status !== 'active' || !game.clockStarted) return reply({ ok: false, error: 'The game is not active.' });
    if (game.drawOfferBy === color) return reply({ ok: false, error: 'You have already offered a draw.' });
    if (game.drawOfferBy === otherColor(color)) return reply({ ok: false, error: 'Your opponent has already offered a draw. Respond to their offer.' });
    game.drawOfferBy = color;
    emitGameState(game);
    return reply({ ok: true });
  });

  socket.on('game:draw:accept', (payload, callback) => {
    const reply = safeAck(callback);
    const roomCode = normalizeRoomCode(payload && payload.roomCode);
    const game = games.get(roomCode);
    if (!game || socket.data.gameRoom !== roomCode) return reply({ ok: false, error: 'Game not found.' });
    const color = socket.data.gameColor;
    if (color !== 'white' && color !== 'black') return reply({ ok: false, error: 'Spectators cannot accept a draw.' });
    if (game.status !== 'active') return reply({ ok: false, error: 'The game is not active.' });
    if (!game.drawOfferBy || game.drawOfferBy === color) return reply({ ok: false, error: 'There is no draw offer for you to accept.' });
    finishGame(game, 'draw', 'agreement');
    return reply({ ok: true });
  });

  socket.on('game:draw:decline', (payload, callback) => {
    const reply = safeAck(callback);
    const roomCode = normalizeRoomCode(payload && payload.roomCode);
    const game = games.get(roomCode);
    if (!game || socket.data.gameRoom !== roomCode) return reply({ ok: false, error: 'Game not found.' });
    const color = socket.data.gameColor;
    if (color !== 'white' && color !== 'black') return reply({ ok: false, error: 'Spectators cannot decline a draw.' });
    if (game.status !== 'active') return reply({ ok: false, error: 'The game is not active.' });
    if (!game.drawOfferBy || game.drawOfferBy === color) return reply({ ok: false, error: 'There is no draw offer for you to decline.' });
    game.drawOfferBy = null;
    emitGameState(game);
    io.to(gameRoom(roomCode)).emit('game:notice', { message: 'Draw offer declined. The game continues.' });
    return reply({ ok: true });
  });

  /* ------------------------------ Disconnect ------------------------------ */

  function leaveGameRoom(sock, roomCode) {
    const game = games.get(roomCode);
    const color = sock.data.gameColor;
    if (game && (color === 'white' || color === 'black') && game[color]) {
      const player = game[color];
      if (player.socketIds.delete(sock.id)) {
        player.connected = player.socketIds.size > 0;
        if (game.status === 'active') emitGameState(game);
      }
    }
    sock.leave(gameRoom(roomCode));
    sock.data.gameRoom = null;
    sock.data.gameColor = null;
  }

  socket.on('disconnect', () => {
    removeQueueBySocket(socket.id);

    if (socket.data.gameRoom) {
      leaveGameRoom(socket, socket.data.gameRoom);
    }

    const set = presence.get(userId);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        presence.delete(userId);
        expireChallengesForUser(userId);
        scheduleLobbyUpdate();
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Server-side timers: clocks, timeout detection, cleanup                     */
/* -------------------------------------------------------------------------- */

let tickCounter = 0;

setInterval(() => {
  const now = Date.now();
  tickCounter += 1;

  for (const game of games.values()) {
    if (game.status === 'active' && game.clockStarted) {
      const clocks = effectiveClocks(game, now);
      const turn = game.chess.turn();
      const timeLeft = turn === 'w' ? clocks.whiteMs : clocks.blackMs;
      if (timeLeft <= 0) {
        if (turn === 'w') game.white.timeMs = 0; else if (game.black) game.black.timeMs = 0;
        finishGame(game, turn === 'w' ? 'black' : 'white', 'timeout');
      } else if (tickCounter % 5 === 0) {
        emitClock(game);
      }
    }
  }

  // Periodic cleanup of stale in-memory rooms (database history is kept).
  if (tickCounter % 300 === 0) {
    for (const [roomCode, game] of games) {
      const room = io.sockets.adapter.rooms.get(gameRoom(roomCode));
      const roomEmpty = !room || room.size === 0;
      if (game.status === 'completed' && roomEmpty && game.endedAt && now - game.endedAt > 30 * 60 * 1000) {
        games.delete(roomCode);
      } else if (game.status === 'waiting' && !game.challenge && roomEmpty && now - game.createdAt > 30 * 60 * 1000) {
        activeGameByUser.delete(game.white.id);
        games.delete(roomCode);
      } else if (game.status === 'waiting' && game.challenge && now > game.challenge.expiresAt + 5000) {
        expireChallenge(game, 'expired');
      }
    }
  }
}, 200);

/* -------------------------------------------------------------------------- */
/* API error handling & 404                                                   */
/* -------------------------------------------------------------------------- */

app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found.' }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON request.' });
  console.error('Unhandled request error:', err);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
  return res.status(500).send('Something went wrong.');
});

app.use((req, res) => {
  res.status(404).send('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found - ChessMaster</title><link rel="stylesheet" href="/css/style.css"></head><body class="simple-message-page"><main class="simple-message"><h1>404</h1><p>We could not find that page.</p><a class="btn btn-primary" href="/">Back to ChessMaster</a></main></body></html>');
});

/* -------------------------------------------------------------------------- */
/* Start server                                                               */
/* -------------------------------------------------------------------------- */

restoreActiveGames();

server.listen(PORT, () => {
  console.log(`\n  ChessMaster - Online Chess Arena`);
  console.log(`  ---------------------------------`);
  console.log(`  Environment : ${NODE_ENV}`);
  console.log(`  Database    : ${dbPath}`);
  console.log(`  Listening   : http://localhost:${PORT}\n`);
});

function shutdown() {
  console.log('\nShutting down ChessMaster...');
  io.close(() => {
    server.close(() => {
      try { db.close(); } catch (err) { /* ignore */ }
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
