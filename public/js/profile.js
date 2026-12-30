/*
 * ChessMaster profile page controller.
 * Shows real account stats and rated game history, and lets the player edit
 * their display name, avatar piece and avatar colour.
 */
(function () {
  'use strict';

  const CM = window.ChessMaster;
  const { api, icon, escapeHtml, avatarHtml, displayNameOf, formatDateTime, formatDuration, toast } = CM;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const PAGE_SIZE = 10;

  const state = {
    user: null,
    stats: null,
    draft: { avatar: 'knight', avatarColor: 'emerald', displayName: '' },
    games: [],
    total: 0,
    loadingMore: false,
    saving: false,
  };

  /* ---------------------------------------------------------------------- */
  /* Rendering                                                              */
  /* ---------------------------------------------------------------------- */

  function renderHero() {
    const { user, stats } = state;
    if (!user) return;
    $('#profile-avatar').innerHTML = avatarHtml(user, 'xl');
    $('#profile-name').textContent = displayNameOf(user);
    $('#profile-handle').textContent = `@${user.username}`;
    const joined = user.createdAt ? new Date(user.createdAt) : null;
    $('#profile-joined').innerHTML = joined
      ? `${icon('calendar', 14)} Joined ${escapeHtml(joined.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))}`
      : '';
    $('#profile-rating').textContent = stats.rating;
    $('#profile-peak').textContent = `Peak ${stats.highestRating}`;

    $('#ps-games').textContent = stats.gamesPlayed;
    $('#ps-wins').textContent = stats.wins;
    $('#ps-draws').textContent = stats.draws;
    $('#ps-losses').textContent = stats.losses;
    $('#ps-winrate').textContent = `${stats.gamesPlayed ? stats.winRate : 0}%`;

    $('#account-username').textContent = `@${user.username}`;
    $('#account-email').textContent = user.email || '—';
    $('#account-fullname').textContent = user.fullName || '—';
  }

  function renderEditor() {
    const draft = state.draft;
    $('#avatar-preview').innerHTML = `${avatarHtml({ avatar: draft.avatar, avatarColor: draft.avatarColor }, 'lg')}
      <div class="profile-preview-copy">
        <strong>${escapeHtml(draft.displayName || state.user.username)}</strong>
        <span>@${escapeHtml(state.user.username)} · ${state.stats.rating} rating</span>
      </div>`;
    $$('#avatar-picker [data-avatar]').forEach((btn) => {
      const selected = btn.dataset.avatar === draft.avatar;
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    $$('#color-picker [data-color]').forEach((btn) => {
      const selected = btn.dataset.color === draft.avatarColor;
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
  }

  function syncDraftFromUser() {
    const u = state.user;
    state.draft.avatar = CM.AVATARS.includes(u.avatar) ? u.avatar : 'knight';
    state.draft.avatarColor = CM.AVATAR_COLORS.includes(u.avatarColor) ? u.avatarColor : 'emerald';
    state.draft.displayName = u.displayName || u.username;
    const input = $('#display-name-input');
    if (input) input.value = state.draft.displayName;
    renderEditor();
  }

  function deltaHtml(delta) {
    const n = Number(delta) || 0;
    if (!n) return '<span class="muted">±0</span>';
    return `<span class="${n > 0 ? 'delta-plus' : 'delta-minus'}">${n > 0 ? '+' : ''}${n}</span>`;
  }

  function historyRow(game) {
    const resultClass = game.result === 'win' ? 'result-win' : game.result === 'loss' ? 'result-loss' : 'result-draw';
    const resultText = game.result === 'win' ? 'W' : game.result === 'loss' ? 'L' : 'D';
    const opponent = displayNameOf(game.opponent);
    const reason = CM.reasonLabel(game.resultReason);
    return `
      <div class="game-row">
        <span class="result-icon ${resultClass}" title="${escapeHtml(game.result)}">${resultText}</span>
        <div class="game-opponent">
          <strong>vs ${escapeHtml(opponent)}</strong>
          <span>${game.color === 'white' ? 'White' : 'Black'} &middot; ${escapeHtml(reason)} &middot; ${game.timeControl} min${game.isPrivate ? ' &middot; Private' : ''} &middot; ${game.moveCount} moves</span>
        </div>
        <div class="game-side-meta">
          ${deltaHtml(game.ratingDelta)} rating<br>
          ${escapeHtml(formatDateTime(game.playedAt))} &middot; ${escapeHtml(formatDuration(game.durationMs))}
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-replay-id="${game.id}">${icon('eye', 15)}<span>Replay</span></button>
      </div>`;
  }

  function renderHistory() {
    const listEl = $('#history-list');
    if (!listEl) return;
    const games = state.games;
    if (!games.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <span class="empty-state-icon">${icon('swords', 26)}</span>
          <h3>No finished games yet</h3>
          <p>Play your first rated game and it will show up here with full replay analysis.</p>
          <a class="btn btn-primary" href="/dashboard#play">${icon('swords', 17)}<span>Play a game</span></a>
        </div>`;
    } else {
      listEl.innerHTML = games.map(historyRow).join('');
    }
    const total = Number(state.total) || games.length;
    $('#history-total').textContent = `${total} game${total === 1 ? '' : 's'}`;
    $('#history-note').textContent = total
      ? `Showing ${games.length} of ${total} completed rated game${total === 1 ? '' : 's'}.`
      : 'Every rated game you have completed will appear here.';
    const moreBtn = $('#history-more');
    if (moreBtn) moreBtn.hidden = games.length >= total;
  }

  /* ---------------------------------------------------------------------- */
  /* Data loading                                                           */
  /* ---------------------------------------------------------------------- */

  async function loadProfile() {
    const loading = $('#profile-loading');
    const content = $('#profile-content');
    try {
      const [profile, recent] = await Promise.all([
        api('/api/profile'),
        api(`/api/games/recent?limit=${PAGE_SIZE}&offset=0`)
      ]);
      state.user = profile.user;
      state.stats = profile.stats;
      state.games = recent.games || [];
      state.total = recent.total != null ? recent.total : state.games.length;
      renderHero();
      syncDraftFromUser();
      renderHistory();
      if (loading) loading.hidden = true;
      if (content) content.hidden = false;
    } catch (err) {
      if (loading) {
        loading.innerHTML = `<span class="empty-state-icon">${icon('alert', 26)}</span><h3>Could not load your profile</h3><p>${escapeHtml(err.message || 'Something went wrong.')}</p><button type="button" class="btn btn-primary" id="profile-retry">${icon('refresh', 17)}<span>Try again</span></button>`;
        const retry = $('#profile-retry');
        if (retry) retry.addEventListener('click', () => {
          loading.innerHTML = '<span class="spinner spinner-lg"></span><p>Loading your profile...</p>';
          loadProfile();
        });
      }
    }
  }

  async function loadMoreGames() {
    if (state.loadingMore) return;
    state.loadingMore = true;
    const btn = $('#history-more');
    CM.setButtonLoading(btn, true, 'Loading...');
    try {
      const data = await api(`/api/games/recent?limit=${PAGE_SIZE}&offset=${state.games.length}`);
      const incoming = data.games || [];
      state.total = data.total != null ? data.total : state.total;
      const known = new Set(state.games.map((g) => g.id));
      incoming.forEach((g) => { if (!known.has(g.id)) state.games.push(g); });
      renderHistory();
    } catch (err) {
      toast(err.message || 'Could not load more games.', 'error');
    } finally {
      state.loadingMore = false;
      if (btn) CM.setButtonLoading(btn, false);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Saving                                                                 */
  /* ---------------------------------------------------------------------- */

  function showFormMessage(type, message) {
    const el = $('#profile-form-message');
    if (!el) return;
    if (!message) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.className = `form-message ${type}`;
    el.textContent = message;
  }

  async function saveProfile(force) {
    if (state.saving || !state.user) return;
    const draft = state.draft;
    const displayName = force ? draft.displayName : ($('#display-name-input').value || '').trim();
    state.draft.displayName = displayName;
    showFormMessage(null, '');

    if (displayName.length < 2 || displayName.length > 40 || !/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} _.'-]*$/u.test(displayName)) {
      showFormMessage('error', "Display name must be 2-40 characters using letters, numbers, spaces, _ . ' - only.");
      $('#display-name-input').focus();
      CM.Sound.play('error');
      return;
    }
    if (!force) {
      const unchanged = displayName === (state.user.displayName || state.user.username)
        && draft.avatar === state.user.avatar
        && draft.avatarColor === state.user.avatarColor;
      if (unchanged) {
        toast('Nothing has changed yet.', 'info');
        return;
      }
    }

    state.saving = true;
    const btn = $('#profile-save-btn');
    CM.setButtonLoading(btn, true, 'Saving...');
    try {
      const body = {};
      if (displayName !== state.user.displayName) body.displayName = displayName;
      if (draft.avatar !== state.user.avatar) body.avatar = draft.avatar;
      if (draft.avatarColor !== state.user.avatarColor) body.avatarColor = draft.avatarColor;
      if (!Object.keys(body).length) body.displayName = displayName;
      const data = await api('/api/profile', { method: 'PATCH', body });
      state.user = data.user;
      state.stats = data.stats || state.stats;
      renderHero();
      syncDraftFromUser();
      showFormMessage('success', data.message || 'Profile updated successfully.');
      CM.Sound.play('success');
      toast(data.message || 'Profile updated.', 'success');
      try {
        const fresh = await CM.getMe(true);
        if (fresh && fresh.user) CM.renderSidebarUser(fresh.user, fresh.stats);
      } catch (err) { /* sidebar already updated from local data */ }
    } catch (err) {
      showFormMessage('error', err.message || 'Could not save your profile.');
      CM.Sound.play('error');
      toast(err.message || 'Could not save your profile.', 'error');
    } finally {
      state.saving = false;
      CM.setButtonLoading(btn, false);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Bindings                                                               */
  /* ---------------------------------------------------------------------- */

  function bindUi() {
    const picker = $('#avatar-picker');
    if (picker) {
      picker.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-avatar]');
        if (!btn) return;
        state.draft.avatar = btn.dataset.avatar;
        renderEditor();
        CM.Sound.play('select');
      });
    }
    const colors = $('#color-picker');
    if (colors) {
      colors.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-color]');
        if (!btn) return;
        state.draft.avatarColor = btn.dataset.color;
        renderEditor();
        CM.Sound.play('select');
      });
    }
    const input = $('#display-name-input');
    if (input) {
      input.addEventListener('input', () => {
        state.draft.displayName = input.value;
        renderEditor();
        const msg = $('#profile-form-message');
        if (msg) msg.hidden = true;
      });
    }
    const form = $('#profile-form');
    if (form) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        saveProfile(false);
      });
    }
    const moreBtn = $('#history-more');
    if (moreBtn) moreBtn.addEventListener('click', loadMoreGames);

    document.addEventListener('click', (event) => {
      const replay = event.target.closest('[data-replay-id]');
      if (replay) {
        event.preventDefault();
        CM.openGameViewer(replay.dataset.replayId);
      }
    });

    document.addEventListener('cm:user-loaded', (event) => {
      const data = event.detail;
      if (!data || !data.user || !state.user) return;
      // Keep the page in sync if the shared auth layer refreshed the user.
      if (data.user.updatedAt && data.user.updatedAt !== state.user.updatedAt) {
        state.user = data.user;
        if (data.stats) state.stats = data.stats;
        renderHero();
      }
    });
  }

  function init() {
    bindUi();
    loadProfile();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
