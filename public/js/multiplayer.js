/*
 * ChessMaster game page controller.
 * Renders server-authoritative game state, drives click-to-move input with
 * server-provided legal moves, synchronises clocks, handles promotion,
 * draw offers, resignation, spectator mode, reconnects and result summary.
 */
(function () {
  'use strict';

  const CM = window.ChessMaster;
  const { api, icon, escapeHtml, avatarHtml, displayNameOf, toast } = CM;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const TC_NAMES = { 1: 'Bullet', 3: 'Blitz', 5: 'Blitz', 10: 'Rapid', 15: 'Rapid' };
  const SOLID_GLYPHS = { q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E' };
  const PIECE_NAMES = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' };

  const state = {
    me: null,
    roomCode: '',
    socket: null,
    connected: false,
    joined: false,
    joining: false,
    joinError: null,
    cancelled: null,
    myColor: 'spectator',
    game: null,
    board: null,
    orientation: 'white',
    manualOrientation: null,
    selected: null,
    moving: false,
    awaitingState: false,
    awaitingTimer: null,
    clock: { whiteMs: 0, blackMs: 0, turn: 'w', baseAt: 0, running: false },
    lastTickKey: null,
    resultShownFor: null,
    resultModalDismissed: false,
    lastMoveCountRendered: -1,
    overlayMode: 'connecting',
    promoResolver: null,
    confirmResolver: null,
  };

  /* ---------------------------------------------------------------------- */
  /* Helpers                                                                */
  /* ---------------------------------------------------------------------- */

  function formatClock(ms) {
    const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function turnColor(turn) {
    return turn === 'w' ? 'white' : 'black';
  }

  function otherPlayerColor() {
    if (state.myColor === 'white') return 'black';
    if (state.myColor === 'black') return 'white';
    return null;
  }

  function isPlayer() {
    return state.myColor === 'white' || state.myColor === 'black';
  }

  function emitAck(event, payload, timeoutMs = 9000) {
    return new Promise((resolve, reject) => {
      if (!state.socket || !state.socket.connected) {
        reject(new Error('You are offline. Trying to reconnect...'));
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

  async function copyText(text, okMessage) {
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
    if (copied) toast(okMessage || 'Copied to clipboard.', 'success');
    else toast('Could not copy automatically. Please copy it manually.', 'warning');
  }

  /* ---------------------------------------------------------------------- */
  /* Promotion picker & confirm dialog                                      */
  /* ---------------------------------------------------------------------- */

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
          if (!btn && event.target !== modal) return;
          const choice = btn ? btn.dataset.promoPiece : null;
          modal.hidden = true;
          if (state.promoResolver) { const r = state.promoResolver; state.promoResolver = null; r(choice); }
        });
      }
      modal.innerHTML = `
        <section class="modal promo-modal" role="dialog" aria-modal="true" aria-labelledby="promo-title">
          <span class="eyebrow">Pawn promotion</span>
          <h2 id="promo-title" style="margin-top:0.35rem">Choose your piece</h2>
          <p class="muted small" style="margin-top:0.3rem">Your pawn reached the final rank. Pick what it becomes.</p>
          <div class="promo-options">
            ${['q', 'r', 'b', 'n'].map((piece) => `
              <button type="button" class="promo-btn ${color === 'white' ? 'white' : 'black'}" data-promo-piece="${piece}">
                <span class="promo-glyph">${SOLID_GLYPHS[piece]}</span>
                <span>${PIECE_NAMES[piece]}</span>
              </button>`).join('')}
          </div>
        </section>`;
      modal.hidden = false;
      state.promoResolver = resolve;
    });
  }

  function confirmAction({ title, text, confirmLabel = 'Confirm', danger = true }) {
    return new Promise((resolve) => {
      let modal = document.getElementById('confirm-modal');
      if (!modal) {
        modal = document.createElement('div');
        modal.className = 'modal-backdrop';
        modal.id = 'confirm-modal';
        modal.hidden = true;
        modal.innerHTML = `
          <section class="modal" style="width:min(420px,100%)" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
            <div class="modal-head"><div><h2 id="confirm-title"></h2><p id="confirm-text"></p></div></div>
            <div class="modal-actions">
              <button type="button" class="btn btn-secondary" id="confirm-cancel"></button>
              <button type="button" class="btn" id="confirm-ok"></button>
            </div>
          </section>`;
        document.body.appendChild(modal);
        modal.addEventListener('click', (event) => {
          if (event.target === modal || event.target.closest('#confirm-cancel')) resolveConfirm(false);
          else if (event.target.closest('#confirm-ok')) resolveConfirm(true);
        });
      }
      modal.querySelector('#confirm-title').textContent = title || 'Are you sure?';
      modal.querySelector('#confirm-text').textContent = text || '';
      const okBtn = modal.querySelector('#confirm-ok');
      okBtn.textContent = confirmLabel;
      okBtn.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
      modal.querySelector('#confirm-cancel').textContent = 'Cancel';
      modal.hidden = false;
      state.confirmResolver = resolve;
      okBtn.focus();
    });
  }

  function resolveConfirm(value) {
    const modal = document.getElementById('confirm-modal');
    if (modal) modal.hidden = true;
    if (state.confirmResolver) { const r = state.confirmResolver; state.confirmResolver = null; r(value); }
  }

  /* ---------------------------------------------------------------------- */
  /* Board interaction                                                      */
  /* ---------------------------------------------------------------------- */

  function desiredOrientation() {
    if (state.manualOrientation) return state.manualOrientation;
    const flip = CM.getPrefs().boardFlip;
    if (flip === 'white' || flip === 'black') return flip;
    return state.myColor === 'black' ? 'black' : 'white';
  }

  function canMoveNow() {
    const g = state.game;
    return !!(g && state.joined && state.connected && !state.cancelled
      && g.status === 'active' && g.clockStarted
      && isPlayer() && g.turn === state.myColor[0]
      && !state.moving && !state.awaitingState);
  }

  function applyHighlights() {
    const g = state.game;
    if (!state.board || !g) return;
    let targets = [];
    if (state.selected && canMoveNow() && g.legalMoves && g.legalMoves[state.selected]) {
      targets = g.legalMoves[state.selected];
    }
    state.board.setHighlights({
      selected: state.selected,
      targets,
      lastMove: g.lastMove ? { from: g.lastMove.from, to: g.lastMove.to } : null,
      checkSquare: g.checkSquare || null
    });
  }

  function updateBoardInteractive() {
    if (state.board) state.board.setInteractive(canMoveNow());
  }

  function paintBoard(animateMove) {
    const g = state.game;
    if (!state.board) return;
    if (!g) { state.board.clear(); return; }
    state.board.setPosition(g.fen || CM.INITIAL_FEN, animateMove ? { animateMove } : null);
    applyHighlights();
  }

  function clearSelection() {
    if (!state.selected) return;
    state.selected = null;
    applyHighlights();
  }

  function onSquareClick(square) {
    const g = state.game;
    if (!g || !canMoveNow()) return;
    const legal = g.legalMoves || {};
    const selected = state.selected;

    if (selected) {
      const moves = (legal[selected] || []).filter((m) => m.to === square);
      if (moves.length) {
        if (moves.some((m) => m.promotion)) {
          state.board.setInteractive(false);
          pickPromotion(state.myColor).then((piece) => {
            if (piece) {
              sendMove(selected, square, piece);
            } else {
              applyHighlights();
              updateBoardInteractive();
            }
          });
          return;
        }
        sendMove(selected, square, null);
        return;
      }
    }

    if (legal[square] && legal[square].length) {
      state.selected = selected === square ? null : square;
      if (state.selected) CM.Sound.play('select');
      applyHighlights();
    } else if (selected) {
      state.selected = null;
      applyHighlights();
    }
  }

  async function sendMove(from, to, promotion) {
    if (state.moving || state.awaitingState) return;
    state.moving = true;
    state.awaitingState = true;
    state.selected = null;
    applyHighlights();
    updateBoardInteractive();
    clearTimeout(state.awaitingTimer);
    state.awaitingTimer = setTimeout(() => {
      // Safety net: never leave the board locked forever if a state update was dropped.
      state.moving = false;
      state.awaitingState = false;
      renderAll();
    }, 4500);
    try {
      const res = await emitAck('game:move', { roomCode: state.roomCode, from, to, promotion: promotion || undefined });
      state.moving = false;
      if (!res.ok) {
        state.awaitingState = false;
        clearTimeout(state.awaitingTimer);
        toast(res.error || 'That move could not be played.', 'error');
        CM.Sound.play('error');
        renderAll();
      }
    } catch (err) {
      state.moving = false;
      state.awaitingState = false;
      clearTimeout(state.awaitingTimer);
      toast(err.message, 'error');
      CM.Sound.play('error');
      renderAll();
    }
  }

  function flipBoard() {
    const next = state.orientation === 'white' ? 'black' : 'white';
    state.manualOrientation = next;
    state.orientation = next;
    state.selected = null;
    if (state.board) {
      state.board.setOrientation(next);
      applyHighlights();
    }
    arrangePlayers();
    CM.Sound.play('select');
  }

  /* ---------------------------------------------------------------------- */
  /* Clocks                                                                 */
  /* ---------------------------------------------------------------------- */

  function syncClockFromState(game) {
    if (game.status === 'active' && game.clockStarted) {
      state.clock = { whiteMs: game.whiteMs, blackMs: game.blackMs, turn: game.turn, baseAt: Date.now(), running: true };
    } else {
      state.clock = { whiteMs: game.whiteMs, blackMs: game.blackMs, turn: game.turn, baseAt: Date.now(), running: false };
    }
    state.lastTickKey = null;
  }

  function displayClocks() {
    const c = state.clock;
    let whiteMs = c.whiteMs;
    let blackMs = c.blackMs;
    if (c.running) {
      const elapsed = Math.max(0, Date.now() - c.baseAt);
      if (c.turn === 'w') whiteMs = Math.max(0, whiteMs - elapsed);
      else blackMs = Math.max(0, blackMs - elapsed);
    }
    return { whiteMs, blackMs };
  }

  function updateClocks() {
    const g = state.game;
    if (!g) return;
    const shown = displayClocks();
    const active = g.status === 'active' && g.clockStarted && state.clock.running;
    const activeColor = active ? turnColor(state.clock.turn) : null;
    $$('.player-clock[data-clock-color]').forEach((el) => {
      const color = el.dataset.clockColor;
      const ms = color === 'white' ? shown.whiteMs : shown.blackMs;
      const timeEl = el.querySelector('.clock-time');
      if (timeEl) timeEl.textContent = g.status === 'waiting' && color === 'black' ? formatClock(g.timeControl * 60000) : formatClock(ms);
      el.classList.toggle('active', active && color === activeColor);
      el.classList.toggle('low', active && color === activeColor && ms <= 15000 && ms > 0);
    });

    // Subtle tick in the final 10 seconds of your own clock.
    if (active && activeColor === state.myColor && shown[state.myColor + 'Ms'] <= 10000 && shown[state.myColor + 'Ms'] > 0) {
      const sec = Math.ceil(shown[state.myColor + 'Ms'] / 1000);
      const key = `${state.clock.turn}:${sec}`;
      if (state.lastTickKey !== key) {
        state.lastTickKey = key;
        CM.Sound.play('tick');
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Rendering                                                              */
  /* ---------------------------------------------------------------------- */

  function renderHeader() {
    const g = state.game;
    const codeText = $('#room-code-text');
    if (codeText) codeText.textContent = state.roomCode || '------';
    const chip = $('#room-code-chip');
    if (chip) chip.disabled = !state.roomCode;
    const badge = $('#game-mode-badge');
    if (!badge) return;
    if (g) {
      badge.textContent = `${g.timeControl} min \u00b7 Rated \u00b7 ${g.isPrivate ? 'Private room' : 'Arena'}`;
    } else {
      badge.textContent = 'Rated game';
    }
  }

  function playerStripHtml(color) {
    const g = state.game;
    const p = g ? g[color] : null;
    const sideLabel = color === 'white' ? 'White' : 'Black';
    const initialMs = g ? g.timeControl * 60000 : 0;
    if (!p) {
      return `
        <div class="player-identity">
          <span class="avatar avatar-sm av-slate"><span class="avatar-glyph">\u265E</span></span>
          <div class="player-copy">
            <div class="player-name-row"><span class="player-name">Waiting for opponent...</span></div>
            <div class="player-meta"><span>Share the room code to invite someone</span></div>
          </div>
        </div>
        <div class="player-clocks">
          <div class="player-clock" data-clock-color="${color}">
            <span class="clock-time">${formatClock(initialMs)}</span>
            <span class="clock-label">${sideLabel}</span>
          </div>
        </div>`;
    }
    const isMe = state.me && p.id === state.me.id;
    const connected = !!p.connected;
    const statusHtml = connected
      ? '<span class="player-status"><span class="presence-dot online"></span> Online</span>'
      : '<span class="player-status offline"><span class="presence-dot"></span> Disconnected</span>';
    return `
      <div class="player-identity">
        ${avatarHtml(p, 'sm')}
        <div class="player-copy">
          <div class="player-name-row">
            <span class="player-name">${escapeHtml(displayNameOf(p))}</span>
            ${isMe ? '<span class="you-tag">You</span>' : ''}
          </div>
          <div class="player-meta">
            <span>Rating ${p.rating}</span>
            ${g && g.status === 'completed' ? '' : statusHtml}
            <span>${sideLabel}</span>
          </div>
        </div>
      </div>
      <div class="player-clocks">
        <div class="player-clock" data-clock-color="${color}">
          <span class="clock-time">${formatClock(state.clock[color + 'Ms'])}</span>
          <span class="clock-label">${sideLabel}</span>
        </div>
      </div>`;
  }

  function arrangePlayers() {
    const topEl = $('#top-player');
    const bottomEl = $('#bottom-player');
    if (!topEl || !bottomEl) return;
    const bottomColor = state.orientation === 'white' ? 'white' : 'black';
    const topColor = bottomColor === 'white' ? 'black' : 'white';
    topEl.innerHTML = playerStripHtml(topColor);
    bottomEl.innerHTML = playerStripHtml(bottomColor);
    const g = state.game;
    const activeTurn = g && g.status === 'active' && g.clockStarted ? turnColor(g.turn) : null;
    topEl.classList.toggle('is-turn', activeTurn === topColor);
    bottomEl.classList.toggle('is-turn', activeTurn === bottomColor);
  }

  function renderPanel() {
    const g = state.game;
    const titleEl = $('#game-status-title');
    const badgeEl = $('#turn-badge');
    const details = { time: $('#detail-time'), mode: $('#detail-mode'), side: $('#detail-side'), moves: $('#detail-moves') };
    const alertsEl = $('#game-alerts');
    if (!g) {
      if (titleEl) titleEl.textContent = 'Connecting...';
      if (badgeEl) { badgeEl.textContent = 'Joining'; badgeEl.className = 'badge'; }
      if (alertsEl) alertsEl.innerHTML = '';
      return;
    }
    const alerts = [];
    let title = '';
    let badgeText = '';
    let badgeClass = 'badge';

    if (g.status === 'completed') {
      title = g.resultLabel || 'Game over';
      badgeText = 'Finished';
      badgeClass = g.result === 'draw' ? 'badge badge-draw' : 'badge badge-accent';
    } else if (g.status === 'waiting') {
      title = 'Waiting for an opponent';
      badgeText = 'Waiting';
      badgeClass = 'badge badge-warning';
      alerts.push(`<div class="game-alert info">${icon('link', 17)}<span>You are in the waiting room. Share code <strong class="mono">${escapeHtml(state.roomCode)}</strong> so an opponent can join.</span></div>`);
    } else if (!g.clockStarted) {
      title = 'Getting the board ready';
      badgeText = 'Starting';
      badgeClass = 'badge badge-warning';
      alerts.push(`<div class="game-alert info">${icon('clock', 17)}<span>The clocks start as soon as both players are connected to the board.</span></div>`);
    } else if (state.myColor === 'spectator') {
      title = g.inCheck ? 'Live game - check!' : 'Live game in progress';
      badgeText = 'Live';
      badgeClass = 'badge badge-live';
      alerts.push(`<div class="spectator-banner">${icon('eye', 17)}<span>You are spectating a public rated game. The board updates in real time.</span></div>`);
    } else {
      const myTurn = g.turn === state.myColor[0];
      if (myTurn) {
        title = g.inCheck ? 'Check - your move' : 'Your move';
        badgeText = 'Your turn';
        badgeClass = 'badge badge-accent';
      } else {
        title = 'Opponent is thinking...';
        badgeText = "Opponent's turn";
        badgeClass = 'badge';
      }
      const oppColor = otherPlayerColor();
      const opp = oppColor ? g[oppColor] : null;
      if (opp && !opp.connected) {
        alerts.push(`<div class="game-alert">${icon('wifi-off', 17)}<span>Your opponent disconnected. Their clock keeps running while they are away - you can wait for them to reconnect.</span></div>`);
      }
    }

    if (g.status === 'active' && g.drawOfferBy) {
      if (state.myColor === 'spectator') {
        alerts.push(`<div class="game-alert info">${icon('handshake', 17)}<span>${g.drawOfferBy === 'white' ? 'White' : 'Black'} offered a draw.</span></div>`);
      } else if (g.drawOfferBy === state.myColor) {
        alerts.push(`<div class="game-alert info">${icon('handshake', 17)}<span>You offered a draw. Waiting for your opponent to respond.</span></div>`);
      } else {
        alerts.push(`<div class="game-alert">${icon('handshake', 17)}<span>Your opponent offers a draw. Accept or decline below.</span></div>`);
      }
    }

    if (state.cancelled) {
      title = 'Room closed';
      badgeText = 'Cancelled';
      badgeClass = 'badge badge-danger';
    }

    if (titleEl) titleEl.textContent = title;
    if (badgeEl) { badgeEl.textContent = badgeText; badgeEl.className = badgeClass; }
    if (details.time) details.time.textContent = `${g.timeControl} min \u00b7 ${TC_NAMES[g.timeControl] || 'Rated'}`;
    if (details.mode) details.mode.textContent = `Rated \u00b7 ${g.isPrivate ? 'Private room' : 'Arena'}`;
    if (details.side) details.side.textContent = state.myColor === 'spectator' ? 'Spectator' : (state.myColor === 'white' ? 'White' : 'Black');
    if (details.moves) details.moves.textContent = String(g.moveCount);
    if (alertsEl) alertsEl.innerHTML = alerts.join('');
  }

  function renderControls() {
    const wrap = $('#game-controls');
    if (!wrap) return;
    const g = state.game;
    if (!g || !state.joined || state.cancelled) { wrap.hidden = true; wrap.innerHTML = ''; return; }
    const buttons = [];
    if (isPlayer() && g.status === 'active') {
      if (g.drawOfferBy === state.myColor) {
        buttons.push(`<button type="button" class="btn btn-secondary" disabled>${icon('handshake', 16)}<span>Draw offered</span></button>`);
      } else if (g.drawOfferBy) {
        buttons.push(`<button type="button" class="btn btn-primary" data-action="draw-accept">${icon('handshake', 16)}<span>Accept draw</span></button>`);
        buttons.push(`<button type="button" class="btn btn-secondary" data-action="draw-decline">${icon('close', 16)}<span>Decline draw</span></button>`);
      } else {
        buttons.push(`<button type="button" class="btn btn-secondary" data-action="draw-offer" ${g.clockStarted ? '' : 'disabled'}>${icon('handshake', 16)}<span>Offer draw</span></button>`);
      }
      buttons.push(`<button type="button" class="btn btn-danger-soft" data-action="resign">${icon('flag', 16)}<span>Resign</span></button>`);
    } else if (isPlayer() && g.status === 'waiting') {
      buttons.push(`<button type="button" class="btn btn-danger-soft" data-action="cancel-room">${icon('close', 16)}<span>Cancel room</span></button>`);
    }
    buttons.push(`<button type="button" class="btn btn-secondary" data-action="flip">${icon('flip', 16)}<span>Flip board</span></button>`);
    if (g.status === 'completed' && !state.cancelled) {
      buttons.push(`<button type="button" class="btn btn-secondary" data-action="show-result">${icon('trophy', 16)}<span>Result</span></button>`);
      buttons.push(`<a class="btn btn-secondary" href="/dashboard#play">${icon('refresh', 16)}<span>Play again</span></a>`);
      buttons.push(`<a class="btn btn-primary" href="/dashboard">${icon('home', 16)}<span>Dashboard</span></a>`);
    }
    wrap.innerHTML = buttons.join('');
    wrap.hidden = !buttons.length;
  }

  function renderMoves() {
    const g = state.game;
    const listEl = $('#move-list');
    const countEl = $('#moves-count');
    if (!listEl) return;
    const moves = g && g.moves ? g.moves : [];
    if (countEl) countEl.textContent = `${moves.length} move${moves.length === 1 ? '' : 's'}`;
    if (!moves.length) {
      listEl.innerHTML = '<div class="empty-inline">No moves yet. White moves first.</div>';
      state.lastMoveCountRendered = 0;
      return;
    }
    const rows = [];
    for (let i = 0; i < moves.length; i += 2) {
      const whiteMove = moves[i];
      const blackMove = moves[i + 1];
      const isLastWhite = i === moves.length - 1;
      const isLastBlack = i + 1 === moves.length - 1;
      rows.push(`
        <div class="move-row">
          <span class="move-num">${Math.floor(i / 2) + 1}.</span>
          <span class="move-san ${isLastWhite ? 'is-last' : ''}">${escapeHtml(whiteMove.san)}</span>
          <span class="move-san ${isLastBlack ? 'is-last' : ''}">${blackMove ? escapeHtml(blackMove.san) : ''}</span>
        </div>`);
    }
    listEl.innerHTML = rows.join('');
    if (moves.length !== state.lastMoveCountRendered) listEl.scrollTop = listEl.scrollHeight;
    state.lastMoveCountRendered = moves.length;
  }

  function renderAll() {
    renderHeader();
    arrangePlayers();
    renderPanel();
    renderControls();
    renderMoves();
    updateClocks();
    updateBoardInteractive();
  }

  /* ---------------------------------------------------------------------- */
  /* Overlay                                                                */
  /* ---------------------------------------------------------------------- */

  function updateOverlay() {
    let mode = 'none';
    const g = state.game;
    if (!state.roomCode) mode = 'error';
    else if (state.joinError) mode = 'error';
    else if (state.cancelled) mode = 'cancelled';
    else if (!state.connected) mode = state.joined ? 'reconnecting' : 'connecting';
    else if (!state.joined || !g) mode = 'connecting';
    else if (g.status === 'waiting') mode = 'waiting';
    else if (g.status === 'active' && !g.clockStarted) mode = 'sync';
    else mode = 'none';
    state.overlayMode = mode;
    renderOverlay();
  }

  function renderOverlay() {
    const overlay = $('#board-overlay');
    if (!overlay) return;
    const mode = state.overlayMode;
    if (mode === 'none') {
      overlay.hidden = true;
      overlay.innerHTML = '';
      return;
    }
    overlay.hidden = false;
    let html = '';
    if (mode === 'connecting') {
      html = `
        <div class="board-overlay-card">
          <span class="spinner"></span>
          <h3>Setting up the board...</h3>
          <p>${state.roomCode ? `Joining room <strong class="mono">${escapeHtml(state.roomCode)}</strong>` : 'Connecting to the arena'}.</p>
        </div>`;
    } else if (mode === 'reconnecting') {
      html = `
        <div class="board-overlay-card">
          <span class="spinner"></span>
          <h3>Reconnecting...</h3>
          <p>Your game is saved on the server. Hang tight while we restore your connection.</p>
        </div>`;
    } else if (mode === 'sync') {
      html = `
        <div class="board-overlay-card">
          <span class="spinner"></span>
          <h3>Waiting for both players...</h3>
          <p>The clocks start as soon as both players are on the board. If your opponent hasn't arrived yet, share code <strong class="mono">${escapeHtml(state.roomCode)}</strong> with them.</p>
        </div>`;
    } else if (mode === 'waiting') {
      html = `
        <div class="board-overlay-card">
          <span class="overlay-icon">${icon('link', 26)}</span>
          <h3>Waiting for an opponent</h3>
          <p>Share this code with your opponent. The game starts the moment they join - you will play White.</p>
          <div class="overlay-code">${escapeHtml(state.roomCode)}</div>
          <div class="overlay-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-overlay-action="copy-code">${icon('copy', 16)}<span>Copy code</span></button>
            <button type="button" class="btn btn-secondary btn-sm" data-overlay-action="copy-link">${icon('link', 16)}<span>Copy invite link</span></button>
            <button type="button" class="btn btn-ghost btn-sm" data-overlay-action="cancel-room">${icon('close', 16)}<span>Cancel room</span></button>
          </div>
        </div>`;
    } else if (mode === 'cancelled') {
      html = `
        <div class="board-overlay-card">
          <span class="overlay-icon danger">${icon('flag', 26)}</span>
          <h3>Room closed</h3>
          <p>${escapeHtml(state.cancelled || 'This room is no longer available.')}</p>
          <div class="overlay-actions">
            <a class="btn btn-primary btn-sm" href="/dashboard#play">${icon('swords', 16)}<span>Play a game</span></a>
            <a class="btn btn-secondary btn-sm" href="/dashboard">${icon('home', 16)}<span>Dashboard</span></a>
          </div>
        </div>`;
    } else {
      html = `
        <div class="board-overlay-card">
          <span class="overlay-icon danger">${icon('alert', 26)}</span>
          <h3>Unable to join this game</h3>
          <p>${escapeHtml(state.joinError || 'No game room was specified. Start a game from the Play panel or use a valid invite link.')}</p>
          <div class="overlay-actions">
            ${state.roomCode ? `<button type="button" class="btn btn-secondary btn-sm" data-overlay-action="retry">${icon('refresh', 16)}<span>Try again</span></button>` : ''}
            <a class="btn btn-primary btn-sm" href="/dashboard#play">${icon('swords', 16)}<span>Go to Play</span></a>
            <a class="btn btn-ghost btn-sm" href="/dashboard">${icon('home', 16)}<span>Dashboard</span></a>
          </div>
        </div>`;
    }
    overlay.innerHTML = html;
  }

  function updateConn() {
    const pill = $('#conn-pill');
    const label = $('#conn-label');
    if (!pill || !label) return;
    if (state.connected) {
      pill.classList.add('online');
      pill.classList.remove('offline');
      label.textContent = 'Live';
    } else {
      pill.classList.remove('online');
      pill.classList.add('offline');
      label.textContent = 'Offline';
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Result modal                                                           */
  /* ---------------------------------------------------------------------- */

  function resultKey(game) {
    return `${game.roomCode}:${game.moveCount}:${game.result}:${game.resultReason}:${game.endedAt || ''}`;
  }

  function deltaSpan(delta) {
    const n = Number(delta) || 0;
    const cls = n > 0 ? 'delta-plus' : n < 0 ? 'delta-minus' : '';
    return `<span class="${cls}">${n > 0 ? '+' : ''}${n}</span>`;
  }

  function buildResultHtml() {
    const g = state.game;
    if (!g) return '';
    const reasonText = CM.reasonLabel(g.resultReason || g.result);
    let emblemClass = '';
    let emblemHtml = icon('trophy', 36);
    let title = 'Game over';
    let subtitle = g.resultLabel || 'Game over';
    let stats = [];

    if (state.myColor === 'spectator') {
      title = g.result === 'draw' ? 'Draw' : `${g.result === 'white' ? 'White' : 'Black'} wins`;
      subtitle = `${g.resultLabel || 'Game over'} \u00b7 ${g.timeControl} min rated game`;
      stats = [
        { label: 'White change', value: deltaSpan(g.ratingDeltas && g.ratingDeltas.white) },
        { label: 'Black change', value: deltaSpan(g.ratingDeltas && g.ratingDeltas.black) },
        { label: 'Moves', value: String(g.moveCount) }
      ];
    } else {
      const meP = g[state.myColor] || {};
      const oppP = g[state.myColor === 'white' ? 'black' : 'white'] || {};
      const delta = (g.ratingDeltas && g.ratingDeltas[state.myColor]) || 0;
      const before = Number(meP.rating) || 1200;
      const outcome = g.result === 'draw' ? 'draw' : ((g.result === 'white') === (state.myColor === 'white') ? 'win' : 'loss');
      if (outcome === 'win') {
        emblemClass = 'win';
        emblemHtml = icon('crown', 38);
        title = 'Victory!';
        subtitle = `You won by ${reasonText.toLowerCase()} playing ${state.myColor === 'white' ? 'White' : 'Black'}.`;
      } else if (outcome === 'loss') {
        emblemClass = 'loss';
        emblemHtml = icon('flag', 34);
        title = 'Defeat';
        subtitle = `${escapeHtml(displayNameOf(oppP))} won by ${reasonText.toLowerCase()}.`;
      } else {
        emblemClass = 'draw';
        emblemHtml = icon('handshake', 36);
        title = 'Draw';
        const drawReason = reasonText.toLowerCase().replace(/^draw by\s+/, '').replace(/^draw$/, '');
        subtitle = drawReason ? `The game ended in a draw by ${drawReason}.` : 'The game ended in a draw.';
      }
      stats = [
        { label: 'Your new rating', value: String(before + delta) },
        { label: 'Rating change', value: deltaSpan(delta) },
        { label: 'Moves played', value: String(g.moveCount) }
      ];
    }

    const playersRow = `
      <div class="result-player-note">
        ${avatarHtml(g.white, 'xs')}<span>${escapeHtml(displayNameOf(g.white))} <span class="muted">(White)</span></span>
        <span class="muted">vs</span>
        ${g.black ? `${avatarHtml(g.black, 'xs')}<span>${escapeHtml(displayNameOf(g.black))} <span class="muted">(Black)</span></span>` : ''}
      </div>`;

    return `
      <div class="result-emblem ${emblemClass}">${emblemHtml}</div>
      <h2 class="result-title" id="result-title">${escapeHtml(title)}</h2>
      <p class="result-subtitle">${subtitle}</p>
      ${playersRow}
      <div class="result-stats">
        ${stats.map((s) => `<div class="result-stat"><span>${escapeHtml(s.label)}</span><strong>${s.value}</strong></div>`).join('')}
      </div>
      <div class="result-actions">
        <a class="btn btn-primary" href="/dashboard">${icon('home', 17)}<span>Back to dashboard</span></a>
        ${isPlayer() ? `<a class="btn btn-secondary" href="/dashboard#play">${icon('swords', 17)}<span>Play another game</span></a>` : `<a class="btn btn-secondary" href="/dashboard#watch">${icon('eye', 17)}<span>Watch more games</span></a>`}
        <button type="button" class="btn btn-ghost" data-result-close>${icon('eye', 17)}<span>Review the board</span></button>
      </div>`;
  }

  function showResultModal() {
    const modal = $('#result-modal');
    const card = $('#result-modal-card');
    if (!modal || !card || !state.game) return;
    card.innerHTML = buildResultHtml();
    modal.hidden = false;
    document.body.classList.add('modal-open');
    state.resultModalDismissed = false;
    CM.Sound.play(isPlayer() ? (state.game.result === 'draw' ? 'gameover' : 'success') : 'gameover');
  }

  function closeResultModal() {
    const modal = $('#result-modal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    state.resultModalDismissed = true;
    document.body.classList.remove('modal-open');
  }

  /* ---------------------------------------------------------------------- */
  /* State application                                                      */
  /* ---------------------------------------------------------------------- */

  function handleSounds(prev, game, isNewMove) {
    if (!prev) return;
    if (isNewMove) {
      if (game.status === 'completed') {
        CM.Sound.play(game.resultReason === 'checkmate' ? 'checkmate' : 'gameover');
      } else if (game.inCheck) {
        CM.Sound.play('check');
      } else if (game.lastMove && game.lastMove.captured) {
        CM.Sound.play('capture');
      } else {
        CM.Sound.play('move');
      }
      return;
    }
    if (prev.status === 'waiting' && game.status === 'active') {
      CM.Sound.play('success');
      return;
    }
    if (prev.status === 'active' && game.status === 'completed') {
      CM.Sound.play(game.resultReason === 'checkmate' ? 'checkmate' : 'gameover');
      return;
    }
    if (!prev.clockStarted && game.clockStarted && game.status === 'active') {
      CM.Sound.play('select');
    }
  }

  function applyGameState(game, options = {}) {
    if (!game) return;
    const prev = state.game;
    const initial = !!options.initial;
    const prevMoveCount = prev ? prev.moveCount : -1;

    state.game = game;
    if (initial) {
      state.selected = null;
      state.moving = false;
      state.awaitingState = false;
      clearTimeout(state.awaitingTimer);
      state.lastMoveCountRendered = -1;
    }
    if (prev && game.moveCount > prevMoveCount) {
      state.awaitingState = false;
      state.moving = false;
      clearTimeout(state.awaitingTimer);
    }
    syncClockFromState(game);

    const desired = desiredOrientation();
    const orientationChanged = desired !== state.orientation;
    if (orientationChanged) {
      state.orientation = desired;
      if (state.board) state.board.setOrientation(desired);
    }

    const lastMove = game.lastMove || null;
    const isNewMove = !initial && prev && game.moveCount === prevMoveCount + 1 && lastMove;
    if (!isNewMove) state.selected = null;
    if (state.selected && !(game.legalMoves && game.legalMoves[state.selected])) state.selected = null;

    paintBoard(isNewMove ? { from: lastMove.from, to: lastMove.to } : null);
    renderAll();
    handleSounds(prev, game, isNewMove);
    updateOverlay();

    if (game.status === 'completed') {
      const key = resultKey(game);
      if (state.resultShownFor !== key) {
        state.resultShownFor = key;
        showResultModal();
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Joining & socket events                                                */
  /* ---------------------------------------------------------------------- */

  async function joinRoom() {
    if (state.joining || !state.roomCode) return;
    state.joining = true;
    try {
      const res = await emitAck('game:join', { roomCode: state.roomCode });
      if (!res.ok) {
        state.joined = false;
        state.joinError = res.error || 'Unable to join this game.';
        state.game = null;
        state.overlayMode = 'error';
        renderOverlay();
        renderPanel();
        renderControls();
        return;
      }
      const firstJoin = !state.joined || !state.game;
      state.joinError = null;
      state.cancelled = null;
      state.joined = true;
      state.myColor = (res.color === 'white' || res.color === 'black') ? res.color : 'spectator';
      if (firstJoin) {
        state.manualOrientation = null;
        state.orientation = desiredOrientation();
        state.resultShownFor = null;
        state.resultModalDismissed = false;
      }
      applyGameState(res.state, { initial: firstJoin });
      if (firstJoin && state.myColor === 'spectator') {
        toast('Spectating this game in real time.', 'info', 3000);
      }
    } catch (err) {
      if (!state.joined) {
        state.joinError = err.message || 'Could not join the game.';
        state.overlayMode = 'error';
        renderOverlay();
      }
    } finally {
      state.joining = false;
    }
  }

  function connectSocket() {
    if (typeof window.io !== 'function') {
      state.joinError = 'The real-time library failed to load. Refresh the page and try again.';
      state.overlayMode = 'error';
      renderOverlay();
      return;
    }
    const socket = window.io({ withCredentials: true, transports: ['websocket', 'polling'] });
    state.socket = socket;

    socket.on('connect', () => {
      state.connected = true;
      updateConn();
      if (state.roomCode) joinRoom();
      else updateOverlay();
    });

    socket.on('disconnect', () => {
      state.connected = false;
      if (state.joined) {
        state.moving = false;
        state.awaitingState = false;
        clearTimeout(state.awaitingTimer);
      }
      updateConn();
      updateOverlay();
      updateBoardInteractive();
    });

    socket.on('connect_error', (err) => {
      state.connected = false;
      updateConn();
      if (err && /unauthorized/i.test(err.message || '')) {
        window.location.href = `/login?next=${encodeURIComponent('/game?room=' + state.roomCode)}`;
        return;
      }
      updateOverlay();
    });

    socket.on('game:state', (payload) => {
      if (!payload || payload.roomCode !== state.roomCode) return;
      if (state.cancelled || state.joinError) return;
      applyGameState(payload, { initial: false });
    });

    socket.on('game:clock', (payload) => {
      if (!payload || payload.roomCode !== state.roomCode) return;
      const g = state.game;
      if (!g || g.status !== 'active' || !g.clockStarted) return;
      state.clock = {
        whiteMs: payload.whiteMs,
        blackMs: payload.blackMs,
        turn: payload.turn,
        baseAt: Date.now(),
        running: true
      };
      updateClocks();
    });

    socket.on('game:cancelled', (payload) => {
      if (!payload || payload.roomCode !== state.roomCode) return;
      setCancelled(payload.reason);
    });

    socket.on('game:notice', (payload) => {
      if (payload && payload.message) {
        toast(payload.message, 'info');
        CM.Sound.play('notify');
      }
    });
  }

  function setCancelled(reason) {
    const map = {
      'host-cancelled': 'The host cancelled this room.',
      'replaced': 'This room was replaced by a new game.',
      'expired': 'This room has expired.'
    };
    state.cancelled = map[reason] || 'This room is no longer available.';
    state.selected = null;
    state.moving = false;
    state.awaitingState = false;
    clearTimeout(state.awaitingTimer);
    updateOverlay();
    renderPanel();
    renderControls();
    renderHeader();
    updateBoardInteractive();
    CM.Sound.play('select');
    toast(state.cancelled, 'info');
  }

  /* ---------------------------------------------------------------------- */
  /* UI event bindings                                                      */
  /* ---------------------------------------------------------------------- */

  async function handleOverlayAction(action) {
    if (action === 'copy-code') {
      copyText(state.roomCode, 'Room code copied.');
    } else if (action === 'copy-link') {
      copyText(`${window.location.origin}/game?room=${state.roomCode}`, 'Invite link copied.');
    } else if (action === 'cancel-room') {
      const ok = await confirmAction({
        title: 'Cancel this room?',
        text: 'No opponent has joined yet. The room will be closed and removed from the arena.',
        confirmLabel: 'Cancel room'
      });
      if (!ok) return;
      try {
        const res = await emitAck('game:cancel', { roomCode: state.roomCode });
        if (!res.ok) throw new Error(res.error || 'Could not cancel the room.');
        if (!state.cancelled) setCancelled('host-cancelled');
      } catch (err) {
        toast(err.message, 'error');
      }
    } else if (action === 'retry') {
      state.joinError = null;
      state.cancelled = null;
      state.overlayMode = 'connecting';
      renderOverlay();
      if (state.socket && state.socket.connected) joinRoom();
    }
  }

  async function handleControlAction(action) {
    const g = state.game;
    if (!g || !action) return;
    if (action === 'flip') { flipBoard(); return; }
    if (action === 'show-result') { showResultModal(); return; }
    if (action === 'draw-offer') {
      try {
        const res = await emitAck('game:draw:offer', { roomCode: state.roomCode });
        if (!res.ok) throw new Error(res.error || 'Could not offer a draw.');
        toast('Draw offered to your opponent.', 'info');
      } catch (err) { toast(err.message, 'error'); CM.Sound.play('error'); }
      return;
    }
    if (action === 'draw-accept') {
      try {
        const res = await emitAck('game:draw:accept', { roomCode: state.roomCode });
        if (!res.ok) throw new Error(res.error || 'Could not accept the draw.');
      } catch (err) { toast(err.message, 'error'); CM.Sound.play('error'); }
      return;
    }
    if (action === 'draw-decline') {
      try {
        const res = await emitAck('game:draw:decline', { roomCode: state.roomCode });
        if (!res.ok) throw new Error(res.error || 'Could not decline the draw.');
      } catch (err) { toast(err.message, 'error'); CM.Sound.play('error'); }
      return;
    }
    if (action === 'resign') {
      const ok = await confirmAction({
        title: 'Resign this game?',
        text: 'Your opponent will be awarded the win and both ratings will be updated.',
        confirmLabel: 'Resign game'
      });
      if (!ok) return;
      try {
        const res = await emitAck('game:resign', { roomCode: state.roomCode });
        if (!res.ok) throw new Error(res.error || 'Could not resign the game.');
      } catch (err) { toast(err.message, 'error'); CM.Sound.play('error'); }
      return;
    }
    if (action === 'cancel-room') {
      await handleOverlayAction('cancel-room');
    }
  }

  function bindUi() {
    const boardEl = $('#game-board');
    if (boardEl && window.ChessBoardUI) {
      state.board = new window.ChessBoardUI(boardEl, {
        orientation: 'white',
        interactive: false,
        animate: CM.getPrefs().animationsEnabled,
        coordinates: true,
        onSquareClick
      });
      state.board.setPosition(CM.INITIAL_FEN);
    }

    const chip = $('#room-code-chip');
    if (chip) {
      chip.addEventListener('click', () => {
        if (state.roomCode) copyText(state.roomCode, 'Room code copied.');
      });
    }

    const overlay = $('#board-overlay');
    if (overlay) {
      overlay.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-overlay-action]');
        if (btn) handleOverlayAction(btn.dataset.overlayAction);
      });
    }

    const controls = $('#game-controls');
    if (controls) {
      controls.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-action]');
        if (btn && !btn.disabled) handleControlAction(btn.dataset.action);
      });
    }

    const resultModal = $('#result-modal');
    if (resultModal) {
      resultModal.addEventListener('click', (event) => {
        if (event.target === resultModal || event.target.closest('[data-result-close]')) closeResultModal();
      });
    }

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (state.promoResolver) {
        const r = state.promoResolver; state.promoResolver = null;
        const m = document.getElementById('promo-modal'); if (m) m.hidden = true;
        r(null);
        return;
      }
      if (state.confirmResolver) { resolveConfirm(false); return; }
      const resultModalEl = $('#result-modal');
      if (resultModalEl && !resultModalEl.hidden) closeResultModal();
    });

    document.addEventListener('cm:prefs-changed', () => {
      const prefs = CM.getPrefs();
      if (state.board) state.board.options.animate = prefs.animationsEnabled;
      if (!state.game) return;
      const desired = desiredOrientation();
      if (desired !== state.orientation) {
        state.orientation = desired;
        state.selected = null;
        if (state.board) state.board.setOrientation(desired);
        applyHighlights();
        arrangePlayers();
      }
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Boot                                                                   */
  /* ---------------------------------------------------------------------- */

  async function init() {
    const params = new URLSearchParams(window.location.search);
    state.roomCode = String(params.get('room') || '').trim().toUpperCase();

    let me = null;
    try {
      me = await CM.getMe(true);
      state.me = me.user;
    } catch (err) {
      return;
    }

    const tcPref = (CM.getPrefs().boardFlip === 'white' || CM.getPrefs().boardFlip === 'black') ? CM.getPrefs().boardFlip : 'white';
    state.orientation = tcPref === 'black' ? 'black' : 'white';
    bindUi();

    if (!state.roomCode) {
      state.overlayMode = 'error';
      renderHeader();
      renderOverlay();
      renderPanel();
      renderControls();
      updateConn();
      return;
    }

    renderHeader();
    connectSocket();
    renderAll();
    updateConn();
    updateOverlay();

    setInterval(updateClocks, 100);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
