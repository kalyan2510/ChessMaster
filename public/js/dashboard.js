/*
 * ChessMaster dashboard controller.
 * Drives the Home, Play, Puzzles, Learn, Watch, Leaderboard and Friends panels,
 * the Socket.IO lobby, rated matchmaking, private rooms, friend challenges and
 * the daily puzzle.
 */
(function () {
  'use strict';

  const CM = window.ChessMaster;
  const { api, icon, escapeHtml, avatarHtml, displayNameOf, formatDateTime, formatDuration, toast, setButtonLoading, TIME_CONTROLS } = CM;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const PANELS = {
    home: { title: 'Home', subtitle: 'Your chess command centre' },
    play: { title: 'Play', subtitle: 'Rated matchmaking, private rooms & friend games' },
    puzzles: { title: 'Puzzles', subtitle: 'Daily tactical challenge' },
    learn: { title: 'Learn', subtitle: 'Rules, notation & clock tips' },
    watch: { title: 'Watch', subtitle: 'Live arena games & recent finishes' },
    leaderboard: { title: 'Leaderboard', subtitle: 'Top rated players in the arena' },
    friends: { title: 'Friends', subtitle: 'Your chess network' }
  };
  const TC_NAMES = { 1: 'Bullet', 3: 'Blitz', 5: 'Blitz', 10: 'Rapid', 15: 'Rapid' };

  const state = {
    me: null,
    stats: null,
    prefs: CM.getPrefs(),
    socket: null,
    connected: false,
    socketHadError: false,
    panel: 'home',
    lobby: null,
    navigating: false,
    selectedTime: Number(CM.getPrefs().timerPref) || 5,
    searching: null,
    searchStartedAt: 0,
    searchInterval: null,
    pendingRoom: null,
    puzzle: null,
    puzzleBoard: null,
    puzzleFen: null,
    puzzleLegal: {},
    puzzleSelected: null,
    puzzleLastMove: null,
    puzzleStep: 0,
    puzzleSolved: false,
    puzzleBusy: false,
    puzzleHintShown: false,
    puzzleDailySolved: false,
    friends: { friends: [], incoming: [], outgoing: [] },
    searchResults: null,
    searchQuery: '',
    challengeQueue: [],
    incomingChallenge: null,
    challengeTick: null,
    activeInvite: null,
    inviteFriend: null,
    inviteTime: 5,
    confirmResolver: null,
    leaderboardLoaded: false,
    dashboardData: null,
  };

  /* ---------------------------------------------------------------------- */
  /* Small helpers                                                          */
  /* ---------------------------------------------------------------------- */

  function fmtClock(ms) {
    const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function deltaHtml(delta) {
    const n = Number(delta) || 0;
    if (!n) return '<span class="muted">&plusmn;0</span>';
    return `<span class="${n > 0 ? 'delta-plus' : 'delta-minus'}">${n > 0 ? '+' : ''}${n}</span>`;
  }

  function emitAck(event, payload, timeoutMs = 9000) {
    return new Promise((resolve, reject) => {
      if (!state.socket || !state.socket.connected) {
        reject(new Error('You are offline. Reconnecting to the arena...'));
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('The server did not respond in time. Please try again.'));
      }, timeoutMs);
      state.socket.emit(event, payload, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(response || { ok: false, error: 'Unexpected server response.' });
      });
    });
  }

  function goToGame(roomCode) {
    if (!roomCode || state.navigating) return;
    state.navigating = true;
    window.location.href = `/game?room=${encodeURIComponent(roomCode)}`;
  }

  function setOnlinePill() {
    const pill = $('#online-pill');
    const label = $('#online-count-label');
    if (!pill || !label) return;
    if (!state.connected) {
      pill.classList.remove('is-online');
      label.textContent = 'Offline';
      return;
    }
    pill.classList.add('is-online');
    const count = state.lobby ? state.lobby.onlineCount : 0;
    label.textContent = `${count} online`;
  }

  /* ---------------------------------------------------------------------- */
  /* Panel routing                                                          */
  /* ---------------------------------------------------------------------- */

  function panelFromHash() {
    const key = (window.location.hash || '').replace(/^#/, '').toLowerCase();
    return PANELS[key] ? key : 'home';
  }

  function showPanel(key, options = {}) {
    const next = PANELS[key] ? key : 'home';
    state.panel = next;
    $$('.dash-panel').forEach((panel) => {
      const active = panel.dataset.panel === next;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
    const info = PANELS[next];
    const title = $('#topbar-title');
    const subtitle = $('#topbar-subtitle');
    if (title) title.textContent = info.title;
    if (subtitle) subtitle.textContent = info.subtitle;
    document.body.dataset.page = next;
    CM.setActiveNav(next);
    if (!options.skipHash && window.location.hash !== `#${next}`) {
      try { history.replaceState(null, '', `#${next}`); } catch (err) { /* ignore */ }
    }
    if (next === 'puzzles') ensurePuzzleLoaded();
    if (next === 'leaderboard') loadLeaderboard();
    if (next === 'friends') loadFriends();
    if (next === 'watch') renderWatch();
    if (next === 'play') renderMatchmaking();
    if (next !== 'puzzles') clearPuzzleSelection();
    if (next === 'home') window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function initRouting() {
    const fromUrl = new URLSearchParams(window.location.search).get('panel');
    const initial = fromUrl && PANELS[fromUrl] ? fromUrl : panelFromHash();
    showPanel(initial, { skipHash: true });
    window.addEventListener('hashchange', () => {
      const key = panelFromHash();
      if (key !== state.panel) showPanel(key, { skipHash: true });
    });
    document.addEventListener('click', (event) => {
      const goto = event.target.closest('[data-goto-panel]');
      if (goto) {
        event.preventDefault();
        showPanel(goto.dataset.gotoPanel);
        const anchor = $('#panel-' + goto.dataset.gotoPanel);
        if (anchor) anchor.scrollIntoView({ block: 'start' });
        return;
      }
      const replay = event.target.closest('[data-replay-id]');
      if (replay) {
        event.preventDefault();
        CM.openGameViewer(replay.dataset.replayId);
      }
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Home panel                                                             */
  /* ---------------------------------------------------------------------- */

  function renderStats(stats) {
    if (!stats) return;
    state.stats = stats;
    const set = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
    set('stat-rating', stats.rating);
    set('stat-rating-meta', `Peak ${stats.highestRating} \u00b7 Elo rating`);
    set('stat-games', stats.gamesPlayed);
    set('stat-games-meta', `${stats.wins} wins \u00b7 ${stats.losses} losses \u00b7 ${stats.draws} draws`);
    set('stat-winrate', `${stats.gamesPlayed ? stats.winRate : 0}%`);
    set('stat-winrate-meta', stats.gamesPlayed ? `${stats.wins} of ${stats.gamesPlayed} games won` : 'Play a game to build your record');
    set('stat-best', stats.highestRating);
    if (state.me) CM.renderSidebarUser(state.me, stats);
  }

  function emptyState(iconName, title, text) {
    return `<div class="empty-state"><span class="empty-state-icon">${icon(iconName, 24)}</span><h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p></div>`;
  }

  function recentGameRow(game) {
    const iconText = game.result === 'win' ? 'W' : game.result === 'loss' ? 'L' : 'D';
    const resultClass = game.result === 'win' ? 'result-win' : game.result === 'loss' ? 'result-loss' : 'result-draw';
    const opponent = displayNameOf(game.opponent);
    const reason = CM.reasonLabel(game.resultReason);
    return `
      <div class="game-row">
        <span class="result-icon ${resultClass}" title="${escapeHtml(game.result)}">${iconText}</span>
        <div class="game-opponent">
          <strong>vs ${escapeHtml(opponent)}</strong>
          <span>${game.color === 'white' ? 'White' : 'Black'} &middot; ${escapeHtml(reason)} &middot; ${game.timeControl} min${game.isPrivate ? ' &middot; Private' : ''}</span>
        </div>
        <div class="game-side-meta">
          ${deltaHtml(game.ratingDelta)} rating<br>
          ${escapeHtml(formatDateTime(game.playedAt))}
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-replay-id="${game.id}">${icon('eye', 15)}<span>Replay</span></button>
      </div>`;
  }

  function publicGameRow(game) {
    const resultClass = game.result === 'draw' ? 'result-draw' : 'result-win';
    const iconText = game.result === 'draw' ? '\u00bd' : game.result === 'white' ? '\u2654' : '\u265A';
    const white = displayNameOf(game.white);
    const black = displayNameOf(game.black);
    const winner = game.result === 'draw' ? 'Draw' : `${game.winnerName || (game.whiteWon ? white : black)} won`;
    return `
      <div class="game-row">
        <span class="result-icon ${resultClass}" title="${escapeHtml(winner)}">${iconText}</span>
        <div class="game-opponent">
          <strong>${escapeHtml(white)} vs ${escapeHtml(black)}</strong>
          <span>${escapeHtml(game.resultLabel)} &middot; ${game.timeControl} min &middot; ${game.moveCount} moves</span>
        </div>
        <div class="game-side-meta">
          ${escapeHtml(formatDuration(game.durationMs))}<br>
          ${escapeHtml(formatDateTime(game.playedAt))}
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-replay-id="${game.id}">${icon('eye', 15)}<span>Replay</span></button>
      </div>`;
  }

  function renderHome(data) {
    state.dashboardData = data;
    renderStats(data.stats);
    const recentEl = $('#home-recent-games');
    if (recentEl) {
      const games = data.recentGames || [];
      recentEl.innerHTML = games.length
        ? games.map(recentGameRow).join('')
        : emptyState('swords', 'No games yet', 'Your finished games will appear here. Jump into Play to start your first rated match.');
    }
    const publicEl = $('#home-recent-public');
    if (publicEl) {
      const games = data.recentPublic || [];
      publicEl.innerHTML = games.length
        ? games.map(publicGameRow).join('')
        : emptyState('eye', 'The arena is quiet', 'Finished public games will show up here as soon as players complete them.');
    }
    const daily = data.dailyPuzzle;
    if (daily) {
      $('#home-daily-title').textContent = daily.title;
      $('#home-daily-prompt').textContent = daily.prompt;
      const status = $('#home-daily-status');
      status.textContent = daily.solvedToday ? 'Solved today' : 'Not solved yet';
      status.className = `badge ${daily.solvedToday ? 'badge-accent' : 'badge-warning'}`;
      const btn = $('#home-daily-btn');
      if (btn) btn.querySelector('span:last-child').textContent = daily.solvedToday ? "View today's puzzle" : "Solve today's puzzle";
      const boardEl = $('#home-daily-board');
      if (boardEl && window.ChessBoardUI) {
        if (!boardEl.dataset.ready) {
          const board = new window.ChessBoardUI(boardEl, { interactive: false, animate: false, coordinates: true, orientation: 'white' });
          board.setPosition(daily.fen);
          boardEl.dataset.ready = '1';
        } else {
          boardEl.dataset.ready = '';
          const board = new window.ChessBoardUI(boardEl, { interactive: false, animate: false, coordinates: true, orientation: 'white' });
          board.setPosition(daily.fen);
          boardEl.dataset.ready = '1';
        }
      }
    }
  }

  function renderHomeOnline() {
    const listEl = $('#home-online-list');
    const countEl = $('#home-online-count');
    if (!listEl) return;
    const lobby = state.lobby;
    if (!state.connected || !lobby) {
      if (countEl) countEl.textContent = '0';
      listEl.innerHTML = '<p class="empty-inline">Connecting to the arena...</p>';
      return;
    }
    const players = lobby.players || [];
    if (countEl) countEl.textContent = String(lobby.onlineCount || players.length || 0);
    if (!players.length) {
      listEl.innerHTML = '<p class="empty-inline">No one is online right now.</p>';
      return;
    }
    listEl.innerHTML = players.map((player) => {
      const isMe = state.me && player.id === state.me.id;
      return `
        <div class="online-row">
          ${avatarHtml(player, 'xs')}
          <span class="online-row-info">
            <span class="online-row-name">${escapeHtml(displayNameOf(player))}${isMe ? ' <span class="muted small">(you)</span>' : ''}</span>
            <span class="online-row-meta">@${escapeHtml(player.username)} &middot; <span class="presence-dot online" style="width:7px;height:7px"></span> Online</span>
          </span>
          <span class="online-row-rating">${player.rating}</span>
        </div>`;
    }).join('');
  }

  /* ---------------------------------------------------------------------- */
  /* Play panel: matchmaking & private rooms                                */
  /* ---------------------------------------------------------------------- */

  function selectTimeControl(tc) {
    const value = TIME_CONTROLS.includes(Number(tc)) ? Number(tc) : 5;
    state.selectedTime = value;
    $$('#time-options [data-time-control]').forEach((btn) => {
      const selected = Number(btn.dataset.timeControl) === value;
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    if (state.panel === 'play' && !state.searching) renderMatchmaking();
  }

  function clearSearchInterval() {
    if (state.searchInterval) {
      clearInterval(state.searchInterval);
      state.searchInterval = null;
    }
  }

  function renderMatchmaking() {
    const box = $('#matchmaking-box');
    if (!box) return;
    const tc = state.selectedTime;
    if (state.searching) {
      box.innerHTML = `
        <div class="matchmaking-state">
          <div class="searching-ring"><span class="spinner"></span></div>
          <h3>Searching for an opponent...</h3>
          <p>${tc} min rated game. You will be matched with another online player as soon as one joins the queue.</p>
          <span class="search-elapsed" id="search-elapsed">Elapsed 00:00</span>
          <div class="matchmaking-actions">
            <button type="button" class="btn btn-secondary" data-cancel-search>${icon('close', 17)}<span>Cancel search</span></button>
          </div>
        </div>`;
      updateSearchElapsed();
      return;
    }
    let pendingHtml = '';
    if (state.pendingRoom) {
      pendingHtml = `
        <div class="game-alert info" style="margin-top:0.3rem">
          ${icon('link', 17)}
          <span>Waiting room <strong class="mono">${escapeHtml(state.pendingRoom.roomCode)}</strong> is still open.</span>
          <button type="button" class="btn btn-secondary btn-xs" data-reopen-room>Open</button>
        </div>`;
    }
    box.innerHTML = `
      <div class="matchmaking-state">
        <div class="searching-ring" style="animation:none;background:var(--surface-2);color:var(--text-muted)">${icon('swords', 32)}</div>
        <h3>Ready when you are</h3>
        <p>${tc} min rated game. We will pair you with another online player who chose the same time control.</p>
        <div class="matchmaking-actions">
          <button type="button" class="btn btn-primary btn-lg" data-start-search>${icon('zap', 19)}<span>Find opponent</span></button>
        </div>
        ${pendingHtml}
      </div>`;
  }

  function updateSearchElapsed() {
    const el = $('#search-elapsed');
    if (!el) return;
    const seconds = Math.max(0, Math.floor((Date.now() - state.searchStartedAt) / 1000));
    el.textContent = `Elapsed ${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function setSearching(active, timeControl) {
    if (active) {
      state.searching = { timeControl: timeControl || state.selectedTime };
      state.searchStartedAt = Date.now();
      clearSearchInterval();
      state.searchInterval = setInterval(updateSearchElapsed, 500);
    } else {
      state.searching = null;
      clearSearchInterval();
    }
    if (state.panel === 'play') renderMatchmaking();
  }

  async function startSearch() {
    if (state.searching || state.navigating) return;
    const tc = state.selectedTime;
    try {
      CM.Sound.play('select');
      const res = await emitAck('matchmaking:join', { timeControl: tc });
      if (!res.ok) {
        toast(res.error || 'Could not start matchmaking.', 'error');
        CM.Sound.play('error');
        return;
      }
      if (res.matched && res.roomCode) {
        setSearching(false);
        toast('Opponent found! Starting game...', 'success');
        goToGame(res.roomCode);
        return;
      }
      if (res.searching) {
        setSearching(true, tc);
        if (state.pendingRoom) {
          state.pendingRoom = null;
          hideModal('room-modal');
        }
      }
    } catch (err) {
      toast(err.message, 'error');
      CM.Sound.play('error');
    }
  }

  async function cancelSearch(silent) {
    if (!state.searching) return;
    setSearching(false);
    try {
      if (state.socket && state.socket.connected) await emitAck('matchmaking:cancel', {}, 4000);
    } catch (err) { /* local search is already cleared */ }
    if (!silent) toast('Search cancelled.', 'info');
  }

  async function createPrivateRoom() {
    if (state.navigating) return;
    const btn = $('#create-private-btn');
    const select = $('#private-time');
    const tc = Number(select ? select.value : state.selectedTime) || 5;
    setButtonLoading(btn, true, 'Creating room...');
    try {
      if (state.searching) await cancelSearch(true);
      const res = await emitAck('private:create', { timeControl: tc });
      if (!res.ok) throw new Error(res.error || 'Could not create a private room.');
      state.pendingRoom = { roomCode: res.roomCode, timeControl: tc };
      openRoomModal();
      CM.Sound.play('success');
    } catch (err) {
      toast(err.message, 'error');
      CM.Sound.play('error');
    } finally {
      setButtonLoading(btn, false);
    }
  }

  function openRoomModal() {
    if (!state.pendingRoom) return;
    const { roomCode, timeControl } = state.pendingRoom;
    $('#room-modal-code').textContent = roomCode;
    $('#room-modal-title').textContent = 'Your private room is ready';
    $('#room-modal-text').textContent = `Share this code with your opponent. The game starts as soon as they join.`;
    $('#room-modal-note').textContent = `${timeControl} min rated game. You will play White. Keep this page open or enter the room now.`;
    openModal('room-modal');
    CM.hydrateIcons($('#room-modal'));
  }

  async function copyText(text, button) {
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch (err) { copied = false; }
    if (!copied) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try { copied = document.execCommand('copy'); } catch (err) { copied = false; }
      ta.remove();
    }
    if (copied) {
      toast('Room code copied to clipboard.', 'success');
      if (button) {
        const original = button.innerHTML;
        button.innerHTML = `${icon('check', 17)}<span>Copied!</span>`;
        setTimeout(() => { button.innerHTML = original; }, 1600);
      }
    } else {
      toast('Could not copy automatically. Please copy the code manually.', 'warning');
    }
  }

  function initPlayPanel() {
    selectTimeControl(state.selectedTime);
    const box = $('#matchmaking-box');
    if (box) {
      box.addEventListener('click', (event) => {
        if (event.target.closest('[data-start-search]')) { startSearch(); return; }
        if (event.target.closest('[data-cancel-search]')) { cancelSearch(false); return; }
        if (event.target.closest('[data-reopen-room]')) { openRoomModal(); }
      });
    }
    const timeWrap = $('#time-options');
    if (timeWrap) {
      timeWrap.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-time-control]');
        if (!btn) return;
        if (state.searching) {
          toast('Cancel your current search before changing the time control.', 'info');
          return;
        }
        CM.Sound.play('select');
        selectTimeControl(Number(btn.dataset.timeControl));
      });
    }
    const createBtn = $('#create-private-btn');
    if (createBtn) createBtn.addEventListener('click', createPrivateRoom);

    const joinForm = $('#join-room-form');
    if (joinForm) {
      joinForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const input = $('#join-room-input');
        const code = String(input.value || '').trim().toUpperCase().replace(/\s+/g, '');
        if (!/^[A-Z0-9]{4,10}$/.test(code)) {
          toast('Enter a valid room code (4-10 letters or numbers).', 'error');
          input.focus();
          CM.Sound.play('error');
          return;
        }
        if (state.searching) cancelSearch(true);
        goToGame(code);
      });
      const input = $('#join-room-input');
      if (input) {
        input.addEventListener('input', () => {
          input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
        });
      }
    }

    const roomModal = $('#room-modal');
    if (roomModal) {
      roomModal.addEventListener('click', (event) => {
        if (event.target === roomModal || event.target.closest('[data-room-close]')) {
          hideModal('room-modal');
          return;
        }
        if (event.target.closest('#room-modal-copy')) {
          copyText(state.pendingRoom ? state.pendingRoom.roomCode : '', $('#room-modal-copy'));
          return;
        }
        if (event.target.closest('#room-modal-enter')) {
          if (state.pendingRoom) goToGame(state.pendingRoom.roomCode);
        }
      });
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Generic modals                                                         */
  /* ---------------------------------------------------------------------- */

  function openModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.hidden = false;
    document.body.classList.add('modal-open');
  }

  function hideModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.hidden = true;
    if (!$$('.modal-backdrop').some((m) => !m.hidden)) document.body.classList.remove('modal-open');
  }

  function confirmDialog({ title, text, confirmLabel = 'Confirm', danger = true }) {
    return new Promise((resolve) => {
      state.confirmResolver = resolve;
      $('#confirm-modal-title').textContent = title || 'Are you sure?';
      $('#confirm-modal-text').textContent = text || '';
      const okBtn = $('#confirm-ok-btn');
      okBtn.textContent = confirmLabel;
      okBtn.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
      openModal('confirm-modal');
      okBtn.focus();
    });
  }

  function resolveConfirm(value) {
    hideModal('confirm-modal');
    const resolver = state.confirmResolver;
    state.confirmResolver = null;
    if (resolver) resolver(value);
  }

  function initConfirmModal() {
    const modal = $('#confirm-modal');
    if (!modal) return;
    modal.addEventListener('click', (event) => {
      if (event.target === modal || event.target.closest('#confirm-cancel-btn')) resolveConfirm(false);
      else if (event.target.closest('#confirm-ok-btn')) resolveConfirm(true);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !modal.hidden) resolveConfirm(false);
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Daily puzzle                                                           */
  /* ---------------------------------------------------------------------- */

  function setPuzzleFeedback(type, message) {
    const el = $('#puzzle-feedback');
    if (!el) return;
    el.className = `puzzle-feedback ${type}`;
    el.textContent = message;
  }

  function renderPuzzleMeta() {
    const p = state.puzzle;
    if (!p) return;
    $('#puzzle-title').textContent = p.title;
    $('#puzzle-prompt').textContent = p.prompt;
    const side = $('#puzzle-side-badge');
    side.textContent = p.side === 'b' ? 'Black to move' : 'White to move';
    const moves = $('#puzzle-moves-badge');
    moves.textContent = p.movesToFind > 1 ? `Mate in ${p.movesToFind}` : 'Mate in 1';
    const solvedBadge = $('#puzzle-solved-badge');
    solvedBadge.hidden = !state.puzzleDailySolved;
    const hintBox = $('#puzzle-hint-box');
    if (state.puzzleHintShown && p.hint) {
      hintBox.hidden = false;
      hintBox.innerHTML = `${icon('sparkles', 16)} <strong>Hint:</strong> ${escapeHtml(p.hint)}`;
    } else {
      hintBox.hidden = true;
    }
    const solutionEl = $('#puzzle-solution');
    if (solutionEl && !solutionEl.hidden && state.puzzleSolution) {
      solutionEl.innerHTML = `<span>Winning line:</span>${state.puzzleSolution.map((san, i) => `<span class="sol-move">${i + 1}. ${escapeHtml(san)}</span>`).join('')}`;
    }
  }

  function paintPuzzleBoard() {
    if (!state.puzzleBoard) return;
    state.puzzleBoard.setPosition(state.puzzleFen);
    const targets = state.puzzleSelected ? (state.puzzleLegal[state.puzzleSelected] || []) : [];
    state.puzzleBoard.setHighlights({
      selected: state.puzzleSelected,
      targets,
      lastMove: state.puzzleLastMove ? { from: state.puzzleLastMove.from, to: state.puzzleLastMove.to } : null,
      checkSquare: null
    });
  }

  function clearPuzzleSelection() {
    if (!state.puzzleSelected && state.puzzleBoard) {
      // nothing selected, still make sure stale highlights are cleared when leaving
    }
    state.puzzleSelected = null;
    if (state.puzzleBoard && state.puzzle && !state.puzzleSolved) {
      paintPuzzleBoard();
    }
  }

  function setPuzzleInteractive(interactive) {
    if (state.puzzleBoard) state.puzzleBoard.setInteractive(!!interactive);
  }

  function ensurePuzzleBoard() {
    const el = $('#puzzle-board');
    if (!el || !window.ChessBoardUI) return;
    if (!state.puzzleBoard) {
      const orientation = state.puzzle && state.puzzle.side === 'b' ? 'black' : 'white';
      state.puzzleBoard = new window.ChessBoardUI(el, {
        orientation,
        interactive: false,
        animate: true,
        coordinates: true,
        onSquareClick: onPuzzleSquareClick
      });
    } else if (state.puzzle) {
      state.puzzleBoard.setOrientation(state.puzzle.side === 'b' ? 'black' : 'white');
    }
    state.puzzleBoard.options.animate = CM.getPrefs().animationsEnabled;
  }

  async function ensurePuzzleLoaded(force) {
    if (state.puzzle && !force) {
      ensurePuzzleBoard();
      if (state.puzzleBoard) {
        state.puzzleBoard.setInteractive(!state.puzzleSolved && !state.puzzleBusy);
        paintPuzzleBoard();
      }
      return;
    }
    const title = $('#puzzle-title');
    if (title) title.textContent = "Loading today's puzzle...";
    setPuzzleFeedback('info', 'Loading...');
    try {
      const data = await api('/api/puzzles/daily');
      state.puzzle = data.puzzle;
      state.puzzleDailySolved = !!data.solvedToday;
      state.puzzleHintShown = false;
      state.puzzleSolution = null;
      await resetPuzzleToStart(false);
    } catch (err) {
      setPuzzleFeedback('error', err.message || 'Could not load the puzzle.');
      if (title) title.textContent = 'Puzzle unavailable';
    }
  }

  async function resetPuzzleToStart(announce) {
    const p = state.puzzle;
    if (!p) return;
    try {
      // Re-fetch the puzzle start position from the server so the board is always in sync.
      const data = await api('/api/puzzles/daily');
      state.puzzle = data.puzzle;
      state.puzzleDailySolved = !!data.solvedToday;
    } catch (err) { /* fall back to cached puzzle */ }
    const fresh = state.puzzle;
    state.puzzleFen = fresh.fen;
    state.puzzleLegal = fresh.legalMoves || {};
    state.puzzleLastMove = fresh.lastMove || null;
    state.puzzleStep = fresh.step || 0;
    state.puzzleSelected = null;
    state.puzzleHintShown = false;
    state.puzzleSolution = null;
    state.puzzleBusy = false;
    state.puzzleSolved = !!state.puzzleDailySolved;
    ensurePuzzleBoard();
    paintPuzzleBoard();
    renderPuzzleMeta();
    const solutionEl = $('#puzzle-solution');
    if (solutionEl) solutionEl.hidden = true;
    const hintBtn = $('#puzzle-hint-btn');
    if (hintBtn) hintBtn.disabled = state.puzzleSolved;
    if (state.puzzleSolved) {
      setPuzzleInteractive(false);
      setPuzzleFeedback('success', "You already solved today's puzzle. Come back tomorrow for a new tactic - or replay the position for fun.");
      return;
    }
    state.puzzleBoard.animateNext = true;
    setPuzzleInteractive(true);
    setPuzzleFeedback('info', 'Your move. Find the winning continuation.');
    if (announce) toast('Puzzle reset. Good luck!', 'info');
  }

  function onPuzzleSquareClick(square) {
    const p = state.puzzle;
    if (!p || state.puzzleSolved || state.puzzleBusy) return;
    const legal = state.puzzleLegal || {};
    const selected = state.puzzleSelected;

    if (selected) {
      const moves = (legal[selected] || []).filter((m) => m.to === square);
      if (moves.length) {
        const needsPromotion = moves.some((m) => m.promotion);
        if (needsPromotion) {
          pickPromotion(p.side === 'b' ? 'black' : 'white').then((piece) => {
            if (piece) submitPuzzleMove(selected, square, piece);
          });
          return;
        }
        submitPuzzleMove(selected, square, null);
        return;
      }
    }
    if (legal[square]) {
      state.puzzleSelected = selected === square ? null : square;
      if (state.puzzleSelected) CM.Sound.play('select');
      state.puzzleBoard.setHighlights({
        selected: state.puzzleSelected,
        targets: state.puzzleSelected ? legal[state.puzzleSelected] || [] : [],
        lastMove: state.puzzleLastMove ? { from: state.puzzleLastMove.from, to: state.puzzleLastMove.to } : null
      });
    } else if (selected) {
      state.puzzleSelected = null;
      paintPuzzleBoard();
    }
  }

  async function submitPuzzleMove(from, to, promotion) {
    if (!state.puzzle || state.puzzleBusy) return;
    state.puzzleBusy = true;
    state.puzzleSelected = null;
    paintPuzzleBoard();
    try {
      const res = await api('/api/puzzles/attempt', {
        method: 'POST',
        body: { puzzleId: state.puzzle.id, step: state.puzzleStep, from, to, promotion: promotion || undefined }
      });
      if (!res.correct) {
        setPuzzleFeedback('error', res.message || 'That move is not the solution. Try again.');
        CM.Sound.play('error');
        paintPuzzleBoard();
        return;
      }
      state.puzzleFen = res.fen;
      state.puzzleStep = res.step;
      state.puzzleLastMove = res.lastMove || null;
      state.puzzleLegal = res.legalMoves || {};
      const movingColor = (state.puzzle.side === 'b') ? 'black' : 'white';
      state.puzzleBoard.setOrientation(movingColor);
      paintPuzzleBoard({
        animateMove: res.lastMove ? { from: res.lastMove.from, to: res.lastMove.to } : null
      });
      // paintPuzzleBoard doesn't accept options; animate via setPosition directly.
      state.puzzleBoard.setPosition(res.fen, { animateMove: res.lastMove ? { from: res.lastMove.from, to: res.lastMove.to } : null });
      state.puzzleBoard.setHighlights({ selected: null, targets: [], lastMove: res.lastMove ? { from: res.lastMove.from, to: res.lastMove.to } : null });

      if (res.solved) {
        state.puzzleSolved = true;
        state.puzzleDailySolved = true;
        state.puzzleBusy = false;
        setPuzzleInteractive(false);
        setPuzzleFeedback('success', res.message || 'Checkmate! Puzzle solved.');
        const solutionEl = $('#puzzle-solution');
        state.puzzleSolution = res.solution || [];
        if (solutionEl) {
          solutionEl.hidden = false;
          solutionEl.innerHTML = `<span>Winning line:</span>${state.puzzleSolution.map((san, i) => `<span class="sol-move">${i + 1}. ${escapeHtml(san)}</span>`).join('')}`;
        }
        $('#puzzle-solved-badge').hidden = false;
        const hintBtn = $('#puzzle-hint-btn');
        if (hintBtn) hintBtn.disabled = true;
        CM.Sound.play('checkmate');
        toast('Puzzle solved! Well played.', 'success');
        // Refresh dashboard stats/daily card quietly.
        api('/api/dashboard').then((data) => { if (data) renderHome(data); }).catch(() => {});
        return;
      }
      setPuzzleFeedback('success', res.message || 'Good move! Keep going.');
      CM.Sound.play('move');
    } catch (err) {
      setPuzzleFeedback('error', err.message || 'Could not check that move.');
      CM.Sound.play('error');
      paintPuzzleBoard();
    } finally {
      state.puzzleBusy = false;
      if (!state.puzzleSolved) setPuzzleInteractive(true);
    }
  }

  function initPuzzlePanel() {
    const hintBtn = $('#puzzle-hint-btn');
    if (hintBtn) {
      hintBtn.addEventListener('click', () => {
        if (!state.puzzle) return;
        state.puzzleHintShown = true;
        renderPuzzleMeta();
        CM.Sound.play('select');
      });
    }
    const retryBtn = $('#puzzle-retry-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', async () => {
        if (!state.puzzle) return;
        if (state.puzzleDailySolved && state.puzzleSolved) {
          // Already solved: show the solved board again at the starting position without enabling moves.
          await resetPuzzleToStart(false);
          return;
        }
        state.puzzleSolved = false;
        state.puzzleDailySolved = false;
        const solvedBadge = $('#puzzle-solved-badge');
        if (solvedBadge) solvedBadge.hidden = true;
        await resetPuzzleToStart(true);
      });
    }
    document.addEventListener('cm:prefs-changed', () => {
      if (state.puzzleBoard) state.puzzleBoard.options.animate = CM.getPrefs().animationsEnabled;
    });
  }

  /* Promotion picker used by the puzzle board (and reused on game page separately). */
  let promoResolver = null;
  function pickPromotion(color) {
    return new Promise((resolve) => {
      let modal = document.getElementById('promo-modal');
      if (!modal) {
        modal = document.createElement('div');
        modal.className = 'modal-backdrop';
        modal.id = 'promo-modal';
        modal.hidden = true;
        document.body.appendChild(modal);
        modal.addEventListener('click', (event) => {
          const btn = event.target.closest('[data-promo-piece]');
          const choice = btn ? btn.dataset.promoPiece : null;
          modal.hidden = true;
          if (!$$('.modal-backdrop').some((m) => !m.hidden)) document.body.classList.remove('modal-open');
          if (promoResolver) { const r = promoResolver; promoResolver = null; r(choice); }
        });
      }
      const glyphs = { q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E' };
      const names = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' };
      modal.innerHTML = `
        <section class="modal promo-modal" role="dialog" aria-modal="true" aria-labelledby="promo-title">
          <span class="eyebrow">Pawn promotion</span>
          <h2 id="promo-title" style="margin-top:0.35rem">Choose your piece</h2>
          <p class="muted small" style="margin-top:0.3rem">Your pawn reached the final rank.</p>
          <div class="promo-options">
            ${['q', 'r', 'b', 'n'].map((piece) => `<button type="button" class="promo-btn ${color}" data-promo-piece="${piece}"><span class="promo-glyph">${glyphs[piece]}</span><span>${names[piece]}</span></button>`).join('')}
          </div>
        </section>`;
      modal.hidden = false;
      document.body.classList.add('modal-open');
      promoResolver = resolve;
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Watch panel & leaderboard                                              */
  /* ---------------------------------------------------------------------- */

  function renderLiveGames() {
    const listEl = $('#live-games-list');
    const countEl = $('#live-games-count');
    if (!listEl) return;
    const live = state.lobby ? state.lobby.liveGames || [] : [];
    if (countEl) countEl.textContent = String(live.length);
    if (!state.connected) {
      listEl.innerHTML = '<div class="empty-inline">Reconnecting to the arena...</div>';
      return;
    }
    if (!live.length) {
      listEl.innerHTML = emptyState('eye', 'No live public games', 'When players start a public rated game it will appear here for anyone to watch.');
      return;
    }
    listEl.innerHTML = live.map((game) => `
      <div class="live-row">
        <div class="live-players">
          <div class="live-player">${avatarHtml(game.white, 'xs')}<strong>${escapeHtml(displayNameOf(game.white))}</strong></div>
          <span class="live-vs">vs</span>
          <div class="live-player">${avatarHtml(game.black, 'xs')}<strong>${escapeHtml(displayNameOf(game.black))}</strong></div>
        </div>
        <div class="live-meta">
          <span class="badge">${game.timeControl} min</span>
          <span class="live-clock">${fmtClock(game.whiteMs)} - ${fmtClock(game.blackMs)}</span>
          <span>${game.moveCount} moves</span>
        </div>
        <a class="btn btn-primary btn-sm" href="/game?room=${encodeURIComponent(game.roomCode)}">${icon('eye', 15)}<span>Watch</span></a>
      </div>`).join('');
  }

  function renderWatchRecent() {
    const el = $('#watch-recent-list');
    if (!el) return;
    const games = state.dashboardData ? state.dashboardData.recentPublic || [] : [];
    el.innerHTML = games.length
      ? games.map(publicGameRow).join('')
      : emptyState('clock', 'Nothing finished yet', 'Completed public games will be listed here with full replays.');
  }

  function renderWatch() {
    renderLiveGames();
    renderWatchRecent();
  }

  async function loadLeaderboard() {
    const tbody = $('#leaderboard-body');
    if (!tbody) return;
    try {
      const data = await api('/api/leaderboard');
      const players = data.players || [];
      if (!players.length) {
        tbody.innerHTML = '<tr><td colspan="7"><div class="empty-inline">No ranked players yet.</div></td></tr>';
        return;
      }
      tbody.innerHTML = players.map((player) => {
        const isMe = state.me && player.id === state.me.id;
        const rankClass = player.rank <= 3 ? ` rank-${player.rank}` : '';
        return `
          <tr class="${isMe ? 'is-me' : ''}">
            <td><span class="rank-badge${rankClass}">${player.rank}</span></td>
            <td>
              <div class="player-cell">
                ${avatarHtml(player, 'sm')}
                <div class="player-cell-info">
                  <span class="player-cell-name">${escapeHtml(displayNameOf(player))}${isMe ? ' <span class="badge badge-accent" style="margin-left:0.25rem">You</span>' : ''}</span>
                  <span class="player-cell-user">@${escapeHtml(player.username)}</span>
                </div>
              </div>
            </td>
            <td class="num"><span class="rating-strong">${player.rating}</span></td>
            <td class="num">${player.highestRating}</td>
            <td class="num">${player.gamesPlayed}</td>
            <td class="num">${player.wins} / ${player.draws} / ${player.losses}</td>
            <td class="num">${player.gamesPlayed ? player.winRate + '%' : '\u2014'}</td>
          </tr>`;
      }).join('');
      const note = $('#leaderboard-note');
      if (note) note.textContent = `${players.length} ranked player${players.length === 1 ? '' : 's'} \u00b7 sorted by Elo rating \u00b7 updated ${new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
      state.leaderboardLoaded = true;
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7"><div class="empty-inline">${escapeHtml(err.message || 'Could not load the leaderboard.')}</div></td></tr>`;
    }
  }

  function initWatchAndLeaderboard() {
    const refreshBtn = $('#leaderboard-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async () => {
        setButtonLoading(refreshBtn, true, 'Refreshing...');
        await loadLeaderboard();
        setButtonLoading(refreshBtn, false);
      });
    }
    const watchRefresh = $('#watch-refresh');
    if (watchRefresh) {
      watchRefresh.addEventListener('click', async () => {
        watchRefresh.disabled = true;
        try {
          const data = await api('/api/dashboard');
          state.dashboardData = data;
          renderHome(data);
          renderWatchRecent();
          toast('Recent games refreshed.', 'success');
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          watchRefresh.disabled = false;
        }
      });
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Friends                                                                */
  /* ---------------------------------------------------------------------- */

  async function loadFriends(showLoading) {
    const listEl = $('#friends-list');
    if (showLoading && listEl && !state.friends.friends.length) {
      listEl.innerHTML = '<div class="empty-inline">Loading friends...</div>';
    }
    try {
      const data = await api('/api/friends');
      state.friends = { friends: data.friends || [], incoming: data.incoming || [], outgoing: data.outgoing || [] };
      renderFriends();
    } catch (err) {
      if (listEl) listEl.innerHTML = `<div class="empty-inline">${escapeHtml(err.message || 'Could not load friends.')}</div>`;
    }
  }

  function presenceHtml(online) {
    return online
      ? '<span class="player-status"><span class="presence-dot online"></span> Online</span>'
      : '<span class="player-status offline"><span class="presence-dot"></span> Offline</span>';
  }

  function renderFriends() {
    const { friends, incoming, outgoing } = state.friends;
    const friendsEl = $('#friends-list');
    const list = friendsEl;
    const onlineCount = friends.filter((f) => f.online).length;
    $('#friends-count').textContent = String(friends.length);
    $('#incoming-count').textContent = String(incoming.length);
    $('#outgoing-count').textContent = String(outgoing.length);
    const note = $('#friends-online-note');
    if (note) note.textContent = friends.length ? `${onlineCount} of ${friends.length} online right now` : 'No friends yet - search for players to get started.';

    if (list) {
      if (!friends.length) {
        list.innerHTML = emptyState('users', 'No friends yet', 'Use "Find players" or "Add by username" to send your first friend request.');
      } else {
        list.innerHTML = friends.map((friend) => `
          <div class="friend-row">
            ${avatarHtml(friend, 'sm')}
            <div class="friend-row-info">
              <div class="friend-row-name"><span class="name-text">${escapeHtml(displayNameOf(friend))}</span>${presenceHtml(friend.online)}</div>
              <div class="friend-row-meta">@${escapeHtml(friend.username)} &middot; Rating ${friend.rating}</div>
            </div>
            <div class="friend-actions">
              <button type="button" class="btn ${friend.online ? 'btn-primary' : 'btn-secondary'} btn-sm" data-challenge-friend="${friend.id}" ${friend.online ? '' : 'disabled title="This friend is offline"'} aria-label="Challenge ${escapeHtml(displayNameOf(friend))}">${icon('swords', 15)}<span>Challenge</span></button>
              <button type="button" class="btn btn-danger-soft btn-sm" data-remove-friend="${friend.id}" data-friend-name="${escapeHtml(displayNameOf(friend))}" aria-label="Remove ${escapeHtml(displayNameOf(friend))}">${icon('minus', 15)}<span>Remove</span></button>
            </div>
          </div>`).join('');
      }
    }

    const incomingEl = $('#incoming-list');
    if (incomingEl) {
      incomingEl.innerHTML = incoming.length ? incoming.map((req) => `
        <div class="request-row">
          ${avatarHtml(req, 'sm')}
          <div class="request-row-info">
            <div class="request-row-name">${escapeHtml(displayNameOf(req))}</div>
            <div class="request-row-meta">@${escapeHtml(req.username)} &middot; Rating ${req.rating} &middot; wants to be your friend</div>
          </div>
          <div class="friend-actions">
            <button type="button" class="btn btn-primary btn-sm" data-respond-request="${req.requestId}" data-response="accept">${icon('check', 15)}<span>Accept</span></button>
            <button type="button" class="btn btn-secondary btn-sm" data-respond-request="${req.requestId}" data-response="decline">${icon('close', 15)}<span>Decline</span></button>
          </div>
        </div>`).join('') : '<div class="empty-inline">No incoming requests.</div>';
    }

    const outgoingEl = $('#outgoing-list');
    if (outgoingEl) {
      outgoingEl.innerHTML = outgoing.length ? outgoing.map((req) => `
        <div class="request-row">
          ${avatarHtml(req, 'sm')}
          <div class="request-row-info">
            <div class="request-row-name">${escapeHtml(displayNameOf(req))}</div>
            <div class="request-row-meta">@${escapeHtml(req.username)} &middot; Request sent &middot; waiting for a reply</div>
          </div>
          <div class="friend-actions">
            <button type="button" class="btn btn-danger-soft btn-sm" data-cancel-request="${req.id}" data-friend-name="${escapeHtml(displayNameOf(req))}">${icon('close', 15)}<span>Cancel</span></button>
          </div>
        </div>`).join('') : '<div class="empty-inline">No pending sent requests.</div>';
    }
    if (state.searchResults) renderSearchResults();
  }

  function relationActionHtml(player) {
    if (player.relation === 'friend') {
      const challenge = player.online
        ? `<button type="button" class="btn btn-primary btn-sm" data-search-invite="${player.id}">${icon('swords', 15)}<span>Challenge</span></button>`
        : '';
      return `<span class="badge badge-accent">${icon('check', 13)} Friend</span>${challenge}`;
    }
    if (player.relation === 'outgoing') return '<span class="badge">Request sent</span>';
    if (player.relation === 'incoming') return `<button type="button" class="btn btn-primary btn-sm" data-search-respond="${player.requestId}">${icon('check', 15)}<span>Accept request</span></button>`;
    return `<button type="button" class="btn btn-secondary btn-sm" data-search-add="${escapeHtml(player.username)}">${icon('user-plus', 15)}<span>Add friend</span></button>`;
  }

  function renderSearchResults() {
    const box = $('#player-search-results');
    if (!box) return;
    const results = state.searchResults;
    if (!results) { box.hidden = true; return; }
    box.hidden = false;
    if (!results.length) {
      box.innerHTML = `<div class="empty-inline" style="padding:0.8rem">No players found for "${escapeHtml(state.searchQuery)}".</div>`;
      return;
    }
    box.innerHTML = results.map((player) => `
      <div class="search-result">
        ${avatarHtml(player, 'sm')}
        <div class="search-result-info">
          <div class="search-result-name">${escapeHtml(displayNameOf(player))}</div>
          <div class="search-result-meta">@${escapeHtml(player.username)} &middot; Rating ${player.rating}${player.online ? ' &middot; Online' : ''}</div>
        </div>
        ${relationActionHtml(player)}
      </div>`).join('');
  }

  const runPlayerSearch = CM.debounce(async () => {
    const input = $('#player-search-input');
    if (!input) return;
    const q = input.value.trim();
    state.searchQuery = q;
    if (q.length < 2) {
      state.searchResults = null;
      renderSearchResults();
      if (q.length === 1) toast('Type at least 2 characters to search.', 'info', 1800);
      return;
    }
    const box = $('#player-search-results');
    if (box) { box.hidden = false; box.innerHTML = '<div class="empty-inline" style="padding:0.8rem">Searching...</div>'; }
    try {
      const data = await api(`/api/players/search?q=${encodeURIComponent(q)}`);
      if (input.value.trim() !== q) return;
      state.searchResults = data.players || [];
      renderSearchResults();
    } catch (err) {
      if (box) box.innerHTML = `<div class="empty-inline" style="padding:0.8rem">${escapeHtml(err.message || 'Search failed.')}</div>`;
    }
  }, 320);

  async function sendFriendRequest(username, button) {
    if (!username) return;
    if (button) setButtonLoading(button, true, 'Sending...');
    try {
      const data = await api('/api/friends/request', { method: 'POST', body: { username } });
      toast(data.message || 'Friend request sent.', 'success');
      CM.Sound.play('success');
      await loadFriends();
      if (state.searchQuery && state.searchQuery.length >= 2) {
        try {
          const res = await api(`/api/players/search?q=${encodeURIComponent(state.searchQuery)}`);
          state.searchResults = res.players || [];
          renderSearchResults();
        } catch (err) { /* keep existing results */ }
      }
    } catch (err) {
      toast(err.message, 'error');
      CM.Sound.play('error');
    } finally {
      if (button) setButtonLoading(button, false);
    }
  }

  async function respondFriendRequest(requestId, action, button) {
    if (button) setButtonLoading(button, true, action === 'accept' ? 'Accepting...' : 'Declining...');
    try {
      const data = await api('/api/friends/respond', { method: 'POST', body: { requestId: Number(requestId), action } });
      toast(data.message || 'Done.', 'success');
      CM.Sound.play(action === 'accept' ? 'success' : 'select');
      await loadFriends();
      if (state.searchResults) {
        runPlayerSearch();
      }
    } catch (err) {
      toast(err.message, 'error');
      CM.Sound.play('error');
      await loadFriends();
    } finally {
      if (button) setButtonLoading(button, false);
    }
  }

  async function removeFriendOrRequest(userId, name, outgoingOnly) {
    const ok = await confirmDialog({
      title: outgoingOnly ? 'Cancel friend request?' : 'Remove friend?',
      text: outgoingOnly ? `Cancel the friend request sent to ${name}?` : `Remove ${name} from your friends list? You can always add them again later.`,
      confirmLabel: outgoingOnly ? 'Cancel request' : 'Remove friend'
    });
    if (!ok) return;
    try {
      await api(`/api/friends/${encodeURIComponent(userId)}`, { method: 'DELETE' });
      toast(outgoingOnly ? 'Friend request cancelled.' : `${name} removed from your friends.`, 'success');
      CM.Sound.play('select');
      await loadFriends();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function findLoadedUser(userId) {
    const id = Number(userId);
    const all = [
      ...(state.friends.friends || []),
      ...(state.friends.incoming || []),
      ...(state.friends.outgoing || []),
      ...((state.searchResults || []).map((p) => ({ ...p, online: state.lobby && (state.lobby.players || []).some((lp) => lp.id === p.id) })))
    ];
    return all.find((u) => u.id === id) || null;
  }

  function openInviteModal(friend) {
    if (!friend) return;
    state.inviteFriend = friend;
    state.inviteTime = TIME_CONTROLS.includes(Number(CM.getPrefs().timerPref)) ? Number(CM.getPrefs().timerPref) : 5;
    const preview = $('#invite-modal-friend');
    preview.innerHTML = `${avatarHtml(friend, 'md')}<div class="profile-preview-copy"><strong>${escapeHtml(displayNameOf(friend))}</strong><span>@${escapeHtml(friend.username)} &middot; Rating ${friend.rating}</span></div>`;
    $('#invite-modal-title').textContent = `Challenge ${displayNameOf(friend)}`;
    $('#invite-modal-subtitle').textContent = 'Choose a time control. You will play White and the game is rated.';
    const note = $('#invite-modal-note');
    note.textContent = `${friend.online ? 'They are online now.' : 'They appear to be offline - the challenge may not be seen.'} Challenges expire after 30 seconds.`;
    $$('#invite-time-options [data-invite-time]').forEach((btn) => {
      btn.classList.toggle('selected', Number(btn.dataset.inviteTime) === state.inviteTime);
    });
    openModal('invite-modal');
  }

  async function sendChallenge() {
    const friend = state.inviteFriend;
    if (!friend) return;
    const btn = $('#invite-send-btn');
    setButtonLoading(btn, true, 'Sending...');
    try {
      const res = await emitAck('challenge:send', { friendId: friend.id, timeControl: state.inviteTime });
      if (!res.ok) throw new Error(res.error || 'Could not send the challenge.');
      hideModal('invite-modal');
      state.activeInvite = { roomCode: res.roomCode, friendName: displayNameOf(friend), username: friend.username, timeControl: state.inviteTime };
      $('#invite-wait-title').textContent = 'Waiting for response...';
      $('#invite-wait-text').textContent = `Waiting for ${displayNameOf(friend)} to accept your ${state.inviteTime} min challenge.`;
      openModal('invite-wait-modal');
      CM.Sound.play('notify');
    } catch (err) {
      toast(err.message, 'error');
      CM.Sound.play('error');
    } finally {
      setButtonLoading(btn, false);
    }
  }

  async function cancelActiveInvite(silent) {
    const invite = state.activeInvite;
    state.activeInvite = null;
    hideModal('invite-wait-modal');
    if (!invite) return;
    try {
      if (state.socket && state.socket.connected) await emitAck('challenge:cancel', { roomCode: invite.roomCode }, 4000);
    } catch (err) { /* ignore */ }
    if (!silent) toast('Challenge cancelled.', 'info');
  }

  function addFriendsListeners() {
    document.addEventListener('click', async (event) => {
      const challengeBtn = event.target.closest('[data-challenge-friend]');
      if (challengeBtn) {
        const friend = findLoadedUser(challengeBtn.dataset.challengeFriend);
        if (friend) openInviteModal(friend);
        return;
      }
      const removeBtn = event.target.closest('[data-remove-friend]');
      if (removeBtn) {
        removeFriendOrRequest(Number(removeBtn.dataset.removeFriend), removeBtn.dataset.friendName || 'this player', false);
        return;
      }
      const cancelBtn = event.target.closest('[data-cancel-request]');
      if (cancelBtn) {
        removeFriendOrRequest(Number(cancelBtn.dataset.cancelRequest), cancelBtn.dataset.friendName || 'this player', true);
        return;
      }
      const respondBtn = event.target.closest('[data-respond-request]');
      if (respondBtn) {
        respondFriendRequest(Number(respondBtn.dataset.respondRequest), respondBtn.dataset.response, respondBtn);
        return;
      }
      const searchAdd = event.target.closest('[data-search-add]');
      if (searchAdd) {
        sendFriendRequest(searchAdd.dataset.searchAdd, searchAdd);
        return;
      }
      const searchRespond = event.target.closest('[data-search-respond]');
      if (searchRespond) {
        respondFriendRequest(Number(searchRespond.dataset.searchRespond), 'accept', searchRespond);
        return;
      }
      const searchInvite = event.target.closest('[data-search-invite]');
      if (searchInvite) {
        const friend = findLoadedUser(searchInvite.dataset.searchInvite);
        if (friend) openInviteModal(friend);
      }
    });

    const searchForm = $('#player-search-form');
    if (searchForm) {
      searchForm.addEventListener('submit', (event) => {
        event.preventDefault();
        runPlayerSearch();
      });
    }
    const searchInput = $('#player-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        if (searchInput.value.trim().length < 2) {
          state.searchResults = null;
          state.searchQuery = '';
          renderSearchResults();
        } else {
          runPlayerSearch();
        }
      });
    }
    const addForm = $('#add-friend-form');
    if (addForm) {
      addForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const input = $('#add-friend-input');
        const username = input.value.trim();
        if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
          toast('Enter a valid username (3-20 letters, numbers or underscores).', 'error');
          input.focus();
          return;
        }
        sendFriendRequest(username, addForm.querySelector('button[type="submit"]')).then(() => { input.value = ''; });
      });
    }

    const inviteModal = $('#invite-modal');
    if (inviteModal) {
      inviteModal.addEventListener('click', (event) => {
        if (event.target === inviteModal || event.target.closest('[data-invite-close]')) { hideModal('invite-modal'); return; }
        const timeBtn = event.target.closest('[data-invite-time]');
        if (timeBtn) {
          state.inviteTime = Number(timeBtn.dataset.inviteTime);
          $$('#invite-time-options [data-invite-time]').forEach((btn) => btn.classList.toggle('selected', Number(btn.dataset.inviteTime) === state.inviteTime));
          CM.Sound.play('select');
          return;
        }
        if (event.target.closest('#invite-send-btn')) sendChallenge();
      });
    }
    const waitModal = $('#invite-wait-modal');
    if (waitModal) {
      waitModal.addEventListener('click', (event) => {
        if (event.target.closest('#invite-cancel-btn')) cancelActiveInvite(false);
      });
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Incoming challenges                                                    */
  /* ---------------------------------------------------------------------- */

  function stopChallengeTick() {
    if (state.challengeTick) {
      clearInterval(state.challengeTick);
      state.challengeTick = null;
    }
  }

  function closeIncomingModal() {
    stopChallengeTick();
    state.incomingChallenge = null;
    hideModal('challenge-modal');
    if (state.challengeQueue.length) {
      setTimeout(showNextChallenge, 250);
    }
  }

  function updateChallengeTimer() {
    const current = state.incomingChallenge;
    const el = $('#challenge-modal-timer');
    if (!current || !el) return;
    const left = Math.max(0, Math.ceil((current.expiresAt - Date.now()) / 1000));
    el.textContent = `${left}s`;
    if (left <= 0) {
      removeQueuedChallenge(current.roomCode);
      closeIncomingModal();
    }
  }

  function removeQueuedChallenge(roomCode) {
    state.challengeQueue = state.challengeQueue.filter((c) => c.roomCode !== roomCode);
  }

  function showNextChallenge() {
    if (state.incomingChallenge || !state.challengeQueue.length) return;
    const challenge = state.challengeQueue.shift();
    if (!challenge) return;
    state.incomingChallenge = challenge;
    const from = challenge.from || {};
    const emblem = $('#challenge-emblem');
    emblem.className = 'result-emblem';
    emblem.innerHTML = avatarHtml(from, 'lg');
    $('#challenge-modal-title').textContent = `${displayNameOf(from)} challenges you!`;
    $('#challenge-modal-text').textContent = `@${from.username || 'player'} wants to play a rated ${challenge.timeControl} min game. You will play Black.`;
    $('#challenge-modal-time').textContent = `${challenge.timeControl} min`;
    const acceptBtn = $('#challenge-accept-btn');
    const declineBtn = $('#challenge-decline-btn');
    acceptBtn.disabled = false;
    declineBtn.disabled = false;
    setButtonLoading(acceptBtn, false);
    setButtonLoading(declineBtn, false);
    openModal('challenge-modal');
    CM.hydrateIcons($('#challenge-modal'));
    updateChallengeTimer();
    stopChallengeTick();
    state.challengeTick = setInterval(updateChallengeTimer, 250);
    CM.Sound.play('notify');
    toast(`${displayNameOf(from)} sent you a game challenge.`, 'info');
  }

  async function respondToChallenge(accept) {
    const current = state.incomingChallenge;
    if (!current) return;
    const acceptBtn = $('#challenge-accept-btn');
    const declineBtn = $('#challenge-decline-btn');
    acceptBtn.disabled = true;
    declineBtn.disabled = true;
    try {
      const res = await emitAck('challenge:respond', { roomCode: current.roomCode, accept: !!accept });
      if (!res.ok) throw new Error(res.error || 'This challenge is no longer available.');
      stopChallengeTick();
      state.incomingChallenge = null;
      hideModal('challenge-modal');
      if (accept) {
        toast('Challenge accepted! Starting game...', 'success');
        CM.Sound.play('success');
        goToGame(current.roomCode);
      } else {
        toast('Challenge declined.', 'info');
        if (state.challengeQueue.length) setTimeout(showNextChallenge, 250);
      }
    } catch (err) {
      toast(err.message, 'warning');
      acceptBtn.disabled = false;
      declineBtn.disabled = false;
      removeQueuedChallenge(current.roomCode);
      closeIncomingModal();
    }
  }

  function initChallengeModal() {
    const modal = $('#challenge-modal');
    if (!modal) return;
    $('#challenge-accept-btn').addEventListener('click', () => respondToChallenge(true));
    $('#challenge-decline-btn').addEventListener('click', () => respondToChallenge(false));
  }

  /* ---------------------------------------------------------------------- */
  /* Socket.IO                                                              */
  /* ---------------------------------------------------------------------- */

  function connectSocket() {
    if (typeof window.io !== 'function') {
      toast('Real-time connection library failed to load. Refresh the page.', 'error', 6000);
      return;
    }
    const socket = window.io({ withCredentials: true, transports: ['websocket', 'polling'] });
    state.socket = socket;

    socket.on('connect', () => {
      const wasDisconnected = !state.connected && state.socketHadError;
      state.connected = true;
      state.socketHadError = false;
      setOnlinePill();
      if (wasDisconnected) {
        toast('Back online.', 'success');
        if (state.panel === 'friends') loadFriends();
        if (state.panel === 'leaderboard') loadLeaderboard();
      }
    });

    socket.on('disconnect', (reason) => {
      state.connected = false;
      state.socketHadError = true;
      setOnlinePill();
      renderHomeOnline();
      renderLiveGames();
      if (state.searching) {
        setSearching(false);
        toast('Connection lost. Matchmaking search was cancelled.', 'warning');
      }
      if (state.activeInvite) {
        state.activeInvite = null;
        hideModal('invite-wait-modal');
      }
      if (state.incomingChallenge) {
        stopChallengeTick();
        state.incomingChallenge = null;
        hideModal('challenge-modal');
      }
      if (reason !== 'io client disconnect') {
        // Socket.IO reconnects automatically; reflect that in the UI.
        const lbl = $('#online-count-label');
        if (lbl) lbl.textContent = 'Reconnecting...';
      }
    });

    socket.on('connect_error', async (err) => {
      state.connected = false;
      state.socketHadError = true;
      if (err && /unauthorized/i.test(err.message || '')) {
        window.location.href = '/login';
        return;
      }
      const lbl = $('#online-count-label');
      if (lbl) lbl.textContent = 'Offline';
      try { await CM.getMe(true); } catch (e) { /* api() redirects on 401 */ }
    });

    socket.on('lobby:update', (payload) => {
      state.lobby = payload;
      renderHomeOnline();
      setOnlinePill();
      if (state.panel === 'watch') renderLiveGames();
      if (state.panel === 'friends' && state.friends.friends.length) {
        // Keep friend online indicators fresh.
        let changed = false;
        const onlineIds = new Set((payload.players || []).map((p) => p.id));
        state.friends.friends.forEach((f) => {
          const online = onlineIds.has(f.id);
          if (f.online !== online) { f.online = online; changed = true; }
        });
        if (changed) renderFriends();
      }
    });

    socket.on('game:matched', (payload) => {
      if (!payload || !payload.roomCode) return;
      if (state.searching) setSearching(false);
      toast('Opponent found! Starting game...', 'success');
      CM.Sound.play('success');
      goToGame(payload.roomCode);
    });

    socket.on('matchmaking:cancelled', (payload) => {
      if (!state.searching) return;
      const reason = payload && payload.reason;
      setSearching(false);
      if (reason && reason !== 'cancelled') {
        toast(`Search ended: ${reason}.`, 'info');
      }
    });

    socket.on('challenge:incoming', (payload) => {
      if (!payload || !payload.roomCode) return;
      // If we are already busy searching or in a room modal, still queue it - the player can decide.
      state.challengeQueue.push(payload);
      if (state.incomingChallenge) {
        toast(`${displayNameOf(payload.from)} sent you a game challenge.`, 'info');
      } else {
        showNextChallenge();
      }
    });

    socket.on('challenge:accepted', (payload) => {
      const invite = state.activeInvite;
      if (invite && payload && invite.roomCode === payload.roomCode) {
        state.activeInvite = null;
        hideModal('invite-wait-modal');
        toast(`${invite.friendName} accepted! Starting game...`, 'success');
        CM.Sound.play('success');
        goToGame(payload.roomCode);
      }
    });

    socket.on('challenge:declined', (payload) => {
      const invite = state.activeInvite;
      if (invite && payload && invite.roomCode === payload.roomCode) {
        state.activeInvite = null;
        hideModal('invite-wait-modal');
        toast(`${invite.friendName} declined the challenge.`, 'warning');
        CM.Sound.play('error');
      }
    });

    socket.on('challenge:closed', (payload) => {
      const roomCode = payload && payload.roomCode;
      const reason = payload && payload.reason;
      removeQueuedChallenge(roomCode);
      if (state.incomingChallenge && state.incomingChallenge.roomCode === roomCode) {
        closeIncomingModal();
        if (reason === 'expired') toast('A challenge sent to you expired.', 'info');
      }
      const invite = state.activeInvite;
      if (invite && invite.roomCode === roomCode) {
        state.activeInvite = null;
        hideModal('invite-wait-modal');
        if (reason === 'expired') toast('Your challenge expired without an answer.', 'info');
        else if (reason === 'replaced') toast('Your challenge was replaced.', 'info');
      }
    });

    socket.on('social:update', (payload) => {
      if (!payload) return;
      if (payload.type === 'friend-request') toast(`@${payload.from} sent you a friend request.`, 'info');
      else if (payload.type === 'friend-accepted') toast(`@${payload.from} accepted your friend request.`, 'success');
      else if (payload.type === 'friend-declined') toast(`@${payload.from} declined your friend request.`, 'info');
      else if (payload.type === 'friend-removed') toast(`@${payload.by} removed you from their friends list.`, 'info');
      if (payload.type !== 'friend-request') CM.Sound.play('notify');
      loadFriends();
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Boot                                                                   */
  /* ---------------------------------------------------------------------- */

  async function init() {
    try {
      const me = await CM.getMe(true);
      state.me = me.user;
      state.stats = me.stats;
      state.prefs = CM.getPrefs();
      state.selectedTime = TIME_CONTROLS.includes(Number(state.prefs.timerPref)) ? Number(state.prefs.timerPref) : 5;
      const welcome = $('#welcome-name');
      if (welcome) welcome.textContent = displayNameOf(me.user);
      const avatarLink = $('#topbar-avatar');
      if (avatarLink) avatarLink.innerHTML = avatarHtml(me.user, 'sm');
      renderStats(me.stats);
      const privateTime = $('#private-time');
      if (privateTime) privateTime.value = String(state.selectedTime);
    } catch (err) {
      return; // api() handles 401 redirect; other errors will be picked up below.
    }

    initRouting();
    initConfirmModal();
    initPlayPanel();
    initPuzzlePanel();
    initChallengeModal();
    addFriendsListeners();
    initWatchAndLeaderboard();

    document.addEventListener('cm:prefs-changed', () => {
      state.prefs = CM.getPrefs();
    });

    connectSocket();
    showPanel(state.panel, { skipHash: true });

    try {
      const data = await api('/api/dashboard');
      renderHome(data);
      if (state.panel === 'watch') renderWatchRecent();
      if (state.me) {
        state.stats = data.stats;
        CM.renderSidebarUser(state.me, data.stats);
      }
    } catch (err) {
      toast(err.message || 'Could not load your dashboard.', 'error');
    }

    loadFriends();
    if (state.panel === 'leaderboard') loadLeaderboard();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
