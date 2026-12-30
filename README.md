# ChessMaster - Online Chess Arena

A complete, real-time online multiplayer chess website built with **HTML5, CSS3, vanilla JavaScript, Node.js, Express, Socket.IO, chess.js, SQLite, bcrypt and secure session authentication**.

Every game is played against a real person - there are no bots, fake players or simulated matchmaking. The server is the single source of truth for positions, legal moves, clocks, results and ratings.

---

## Features

### Accounts & security
- Sign up with **Full name, Username, Email, Password and Confirm password** with inline validation on both client and server.
- Passwords hashed with **bcrypt**; login works with either **username or email**.
- Show/hide password toggle, **Remember me** (30-day session) and full logout.
- Server-side sessions stored in SQLite (`express-session` + custom store), `httpOnly` / `SameSite=Lax` cookies, optional secure cookies in production.
- Rate limiting on login/signup, generic login errors, dummy bcrypt compare for unknown users, HTML escaping everywhere, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` and `Permissions-Policy` headers.
- All private pages and APIs require authentication; private games and pages are protected.

### Real-time multiplayer
- **Random rated matchmaking** per time control (1, 3, 5, 10 or 15 minutes). Colours are assigned automatically at random.
- **Private rooms** with shareable codes (create, copy code/link, join by code, cancel while waiting).
- **Friend challenges**: send a direct rated challenge to an online friend (30 second expiry), accept or decline it live.
- Instant board synchronisation over Socket.IO; **all moves are validated on the server** with chess.js (castling, en passant, promotion, check, checkmate, stalemate, threefold repetition, fifty-move rule, insufficient material).
- **Authoritative server clocks**: each player's clock runs only on their turn, starts when both players are connected, survives reconnects and is restored after a server restart.
- Timeout, resignation, draw offers (offer / accept / decline) and agreement draws.
- **Reconnect support**: leaving and returning to an active game restores the exact position and clocks. Opponents see live connection status.
- **Spectator mode** for public games (live arena list in the Watch panel).
- **Rated Elo** (K-factor 32, starting rating 1200) for every completed game - public, private and challenge matches. Full game history with **move-by-move replay viewer**.

### Dashboard & sidebar
The sidebar contains exactly these items and every one is functional:

| Item | What it does |
| --- | --- |
| Home | Stats overview, recent games, latest arena results, daily puzzle card, players online |
| Play | Rated matchmaking, private room creation, join by code |
| Puzzles | Daily server-validated tactical puzzle with hints, retries and solution line |
| Learn | Practical chess rules, notation, special moves and clock tips |
| Watch | Live public games (spectate in real time) and replays of recently finished games |
| Leaderboard | Top 100 players ranked by Elo with peak rating, games and win rate |
| Friends | Search players, add by username, accept/decline requests, online presence, send challenges |
| Profile | Player card, live stats, avatar/display-name editor, full game history with replays |
| Settings | Theme, board theme, piece style, sound, animations, board flip, preferred timer |
| Logout | Ends the session and returns to the login page |

### Customisation
- **Dark / light** colour themes and four **board themes** (Green, Brown, Blue, Slate).
- Three **piece styles** (Classic, Outline, Neon), **sound effects** (Web Audio - no audio files needed), **animations** toggle, **board orientation** (White / Black / Auto) and **preferred timer**.
- Preferences are saved to `localStorage` **and** your account. A tiny inline script in every page's `<head>` applies the saved theme before CSS loads, so there is no flash of the wrong theme.
- Fully **responsive** layout for desktop, tablet and mobile with an off-canvas sidebar.

### Daily puzzles
- Seven curated tactical puzzles that end in forced checkmate, all re-validated with chess.js at server boot.
- A new puzzle is selected each UTC day. The server checks every move against the winning line; wrong or illegal moves are rejected with feedback.
- Solving today's puzzle is recorded per player.

---

## Tech stack

| Layer | Technology |
| --- | --- |
| Server | Node.js, Express 5, Socket.IO 4 |
| Chess rules | chess.js (server-side authority) |
| Database | SQLite via better-sqlite3 |
| Auth | express-session + custom SQLite session store, bcrypt |
| Front end | Semantic HTML5, hand-written CSS3 (custom properties, container queries), vanilla JavaScript |
| Real-time client | Socket.IO browser client (served by the server) |

No front-end frameworks, build tools or external CDNs are used. Icons are an inline SVG sprite and pieces are Unicode chess glyphs styled with CSS.

---

## Project structure

```
ChessMaster/
├── server.js                  # Express app, REST API, Socket.IO real-time engine, clocks & Elo
├── package.json
├── .env.example               # Environment template
├── .env                       # Your local environment (not committed)
├── database/
│   ├── database.js            # SQLite connection, schema and helpers
│   └── chessmaster.db         # Created automatically on first run
├── public/
│   ├── index.html             # Landing page
│   ├── login.html             # Login page
│   ├── signup.html            # Sign up page
│   ├── dashboard.html         # Dashboard shell with Home, Play, Puzzles, Learn, Watch, Leaderboard, Friends
│   ├── game.html              # Live game / waiting room / spectator page
│   ├── profile.html           # Profile, stats, avatar editor, game history
│   ├── settings.html          # Appearance & gameplay settings with live preview
│   ├── css/
│   │   ├── themes.css         # Dark/light variables, board themes, piece styles
│   │   └── style.css          # Complete responsive design system and page styles
│   ├── js/
│   │   ├── chess.js           # ChessBoardUI: board renderer, highlights, animation, interaction
│   │   ├── auth.js            # Shared runtime: prefs, API client, sounds, toasts, sidebar, replay viewer
│   │   ├── dashboard.js       # Dashboard panels, lobby, matchmaking, puzzles, friends, challenges
│   │   ├── multiplayer.js     # Game page controller
│   │   ├── profile.js         # Profile page controller
│   │   └── settings.js        # Settings page controller
│   └── assets/
│       ├── icons/sprite.svg   # SVG icon sprite
│       └── images/            # Logo and favicon
└── README.md
```

---

## Getting started

### Requirements
- **Node.js 18+** (developed and tested on Node 24)
- npm
- Windows, macOS or Linux. `bcrypt` and `better-sqlite3` ship prebuilt binaries for common platforms; otherwise a C/C++ build toolchain is required.

### 1. Install dependencies
```bash
npm install
```

### 2. Configure environment
Copy `.env.example` to `.env` and set a long random `SESSION_SECRET` (at least 32 characters):

```bash
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Paste the generated value into `.env` as `SESSION_SECRET`. The server refuses to start if the secret is missing, shorter than 32 characters or still contains the placeholder text.

### 3. Run the server
```bash
npm start
# or, with auto-restart on file changes:
npm run dev
```

Open **http://localhost:3000**.

On first start the SQLite database (`database/chessmaster.db`) and all tables are created automatically.

### Try the multiplayer features locally
1. Create two accounts (use two browsers or a normal + private/incognito window).
2. In both windows choose **Play**, pick the same time control and click **Find opponent** - both are matched into the same game.
3. To test private rooms: create a room in one window and enter the code (or open the invite link `/game?room=CODE`) in the other.
4. Add each other as friends, then use **Challenge** on the Friends panel.

---

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port the server listens on |
| `NODE_ENV` | `development` | Set to `production` when deployed |
| `SESSION_SECRET` | - | **Required.** Random string of 32+ characters used to sign session cookies |
| `SESSION_DAYS` | `30` | Session lifetime in days when "Remember me" is checked |
| `COOKIE_SECURE` | `false` | Set to `true` only when served over HTTPS |
| `DB_PATH` | `./database/chessmaster.db` | Optional path to the SQLite database file |

For production, serve behind HTTPS (e.g. a reverse proxy) and set `NODE_ENV=production`, `COOKIE_SECURE=true` and a unique `SESSION_SECRET`.

---

## How it works

### Authoritative game model
- Each active game is held in a server-side `Game` object containing a `chess.js` instance, player records, clocks and the move list. It is persisted to SQLite after every move so games survive a server restart.
- Clients never decide whether a move is legal. They send `{ roomCode, from, to, promotion? }`; the server checks turn order, legality, promotion choice and the mover's remaining time before applying the move with chess.js.
- After each accepted move the server checks for checkmate, stalemate, insufficient material, threefold repetition, the fifty-move rule and general draws, then broadcasts the fresh state.
- Clients receive a FEN, the side to move, a `legalMoves` map used for click-to-move highlights, last-move and check squares, and full move history.

### Clocks
- Every time control gives both players N minutes for the whole game.
- A game's clock starts only once **both** players are connected to the board (`clockStarted`).
- On each move the server deducts the elapsed time from the mover and resets the reference time. The server ticks every 200 ms, flags timeouts and emits `game:clock` about once per second.
- Between server ticks the browser counts down locally from the latest authoritative values, then snaps back to each clock update.
- If a player disconnects during an active game, their clock keeps running. Reconnecting restores the game with the correct remaining times.

### Ratings (Elo)
- Starting rating 1200, K-factor 32.
- Expected score: `1 / (1 + 10 ^ ((opponent - player) / 400))`.
- Public, private and friend-challenge games are all rated once completed; aborted or waiting rooms are not.
- Win/loss/draw totals, games played, win rate and peak rating are stored on the user record and shown on the dashboard, profile and leaderboard.

### Reconnect & disconnect
- Socket.IO connections are authenticated with the session cookie (`io.engine.use(sessionMiddleware)`).
- Presence (online players and live public games) is broadcast to the lobby.
- An active game remembers which sockets belong to each player. Disconnecting updates `connected` flags for the opponent; reconnecting to `/game?room=CODE` restores the seat and state.
- On boot, the server reloads unfinished games from SQLite so in-progress games continue after a restart.

### Daily puzzles
- Puzzles are defined server-side as FEN plus a line of moves with optional forced replies.
- `POST /api/puzzles/attempt` replays the line up to the player's current step and validates their move against the expected winning move (or accepts any checkmate for mate-in-1 puzzles).
- A solved puzzle is stored in `puzzle_solves` keyed by user, puzzle and UTC date.

### Preferences & theming
- `cm_prefs` in `localStorage` stores theme, board theme, piece style, sound, animations, board flip and preferred timer.
- Each page's inline head script applies `data-theme`, `data-board`, `data-pieces` and `data-animations` before CSS is painted.
- Changing a setting updates the page and preview instantly and syncs to `PATCH /api/settings` (serialized). On login, account settings are applied automatically.

---

## Real-time API (Socket.IO)

All client emits use acknowledgement callbacks returning `{ ok, ... }`.

| Direction | Event | Payload / Result |
| --- | --- | --- |
| client → server | `matchmaking:join` | `{ timeControl }` → `{ ok, searching, timeControl }` or `{ ok, matched, roomCode }` |
| client → server | `matchmaking:cancel` | `{}` → `{ ok }` |
| client → server | `private:create` | `{ timeControl }` → `{ ok, roomCode, color: 'white' }` |
| client → server | `game:join` | `{ roomCode }` → `{ ok, color: 'white' \| 'black' \| 'spectator', state }` |
| client → server | `game:move` | `{ roomCode, from, to, promotion? }` → `{ ok, gameOver }` |
| client → server | `game:resign` / `game:cancel` | `{ roomCode }` → `{ ok }` |
| client → server | `game:draw:offer` / `game:draw:accept` / `game:draw:decline` | `{ roomCode }` → `{ ok }` |
| client → server | `challenge:send` | `{ friendId, timeControl }` → `{ ok, roomCode, friend }` |
| client → server | `challenge:respond` | `{ roomCode, accept }` → `{ ok, accepted }` or `{ ok, declined }` |
| client → server | `challenge:cancel` | `{ roomCode }` → `{ ok }` |
| server → client | `lobby:update` | `{ onlineCount, players[], liveGames[], serverTime }` |
| server → client | `game:matched` | `{ roomCode, timeControl }` |
| server → client | `game:state` | Full game state (see below) |
| server → client | `game:clock` | `{ roomCode, whiteMs, blackMs, turn, serverTime }` |
| server → client | `game:cancelled` | `{ roomCode, reason }` |
| server → client | `game:notice` | `{ message }` |
| server → client | `challenge:incoming` | `{ roomCode, timeControl, from, expiresAt }` |
| server → client | `challenge:accepted` / `challenge:declined` / `challenge:closed` | Room and player details |
| server → client | `matchmaking:cancelled` | `{ reason }` |
| server → client | `social:update` | `{ type: 'friend-request' \| 'friend-accepted' \| 'friend-declined' \| 'friend-removed', from? }` |

`game:state` includes: `roomCode, status (waiting|active|completed), timeControl, isPrivate, white, black, whiteMs, blackMs, fen, turn, moveCount, moves[], lastMove, inCheck, checkSquare, legalMoves, drawOfferBy, result, resultReason, resultLabel, clockStarted, startedAt, endedAt, serverTime, ratingDeltas`.

---

## REST API summary

| Method & path | Purpose |
| --- | --- |
| `POST /api/auth/signup` | Create account (fullName, username, email, password, confirmPassword) |
| `POST /api/auth/login` | Log in with username or email, optional `remember` |
| `POST /api/auth/logout` | Destroy session |
| `GET /api/auth/me` | Current user and stats |
| `GET /api/settings`, `PATCH /api/settings` | Read / update preferences |
| `GET /api/profile`, `PATCH /api/profile` | Profile with stats / update display name, avatar, avatar colour |
| `GET /api/dashboard` | Stats, recent games, recent public games, daily puzzle card |
| `GET /api/leaderboard` | Top 100 rated players |
| `GET /api/games/recent?limit&offset` | Paginated personal game history |
| `GET /api/games/:id` | Completed game with moves for the replay viewer |
| `GET /api/puzzles/daily` | Today's puzzle with legal moves and solved flag |
| `POST /api/puzzles/attempt` | Validate a puzzle move `{ puzzleId, step, from, to, promotion? }` |
| `GET /api/players/search?q=` | Find players by username or display name |
| `GET /api/friends` | Friends, incoming and outgoing requests |
| `POST /api/friends/request` | Send request `{ username }` |
| `POST /api/friends/respond` | Accept or decline `{ requestId, action }` |
| `DELETE /api/friends/:userId` | Remove friend / cancel outgoing request |

All API responses are JSON. Errors use `{ error: "message" }` with an appropriate HTTP status code.

---

## Pages

| Route | Access | Description |
| --- | --- | --- |
| `/` | Public (redirects to dashboard when logged in) | Landing page with interactive demo board |
| `/login`, `/signup` | Public (redirect when logged in) | Authentication |
| `/dashboard` | Logged in | Panels: `#home`, `#play`, `#puzzles`, `#learn`, `#watch`, `#leaderboard`, `#friends` |
| `/game?room=CODE` | Logged in | Play, waiting room or spectate a game |
| `/profile` | Logged in | Player card, stats, avatar editor, history |
| `/settings` | Logged in | Appearance & gameplay preferences |

Legacy `.html` URLs redirect to their clean equivalents. Unknown pages return a branded 404 page.

---

## Database schema

| Table | Contents |
| --- | --- |
| `users` | Account details, bcrypt hash, display name, avatar piece/colour, rating, peak rating, win/loss/draw counters |
| `user_settings` | Theme, board theme, piece style, sound, animations, board flip, preferred timer |
| `sessions` | Server-side session data and expiry |
| `games` | Room code, players, time control, status/result/reason, current FEN, moves JSON, clocks, rating deltas, timestamps |
| `friendships` | Friend requests and accepted friendships (unique per user pair) |
| `puzzle_solves` | One row per user/puzzle/date solved |

---

## Customisation guide

- **Colours & themes**: edit the custom properties in `public/css/themes.css` (`--accent`, board colours, piece colours, light/dark palettes).
- **Add a board theme**: add a `[data-board="yourtheme"]` block in `themes.css`, add the id to the inline head scripts and settings options, and allow it in `auth.js` / `server.js` validation.
- **Add puzzles**: extend the `PUZZLES` array in `server.js`. Every puzzle is validated at boot and must end in checkmate.
- **Sounds**: generated in `auth.js` with the Web Audio API (`Sound.play(kind)`).

---

## Troubleshooting

- **Server exits with `SESSION_SECRET is missing or too weak`** - create `.env` with a 32+ character random secret.
- **`npm install` fails building native modules** - install Python and a C/C++ build toolchain, or use a Node LTS version with prebuilt binaries.
- **Port already in use** - change `PORT` in `.env`.
- **Real-time features not updating** - check that your network/proxy allows WebSocket upgrades for `/socket.io/` (the client falls back to HTTP long-polling automatically).
- **Reset local database** - stop the server and delete `database/chessmaster.db*`; it will be recreated on next start.

---

## License

This project was built as a complete educational/portfolio chess platform. You are free to use and adapt it for your own purposes.
