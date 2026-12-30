/*
 * ChessMaster settings page controller.
 * Every control updates preferences instantly (and applies them to the live
 * preview), then syncs the change to the account with serialized PATCH calls.
 */
(function () {
  'use strict';

  const CM = window.ChessMaster;
  const { escapeHtml, icon, avatarHtml, toast } = CM;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const DEFAULTS = {
    theme: 'dark',
    boardTheme: 'green',
    pieceStyle: 'classic',
    soundEnabled: true,
    animationsEnabled: true,
    boardFlip: 'auto',
    timerPref: 5
  };

  const state = {
    syncing: false,
    saveQueue: Promise.resolve(),
    pendingSaves: 0,
    saveSeq: 0,
  };

  /* ---------------------------------------------------------------------- */
  /* Sync controls from current preferences                                 */
  /* ---------------------------------------------------------------------- */

  function press(btn, selected) {
    if (!btn) return;
    btn.classList.toggle('selected', selected);
    btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
  }

  function syncControls() {
    const prefs = CM.getPrefs();
    $$('[data-theme-choice]').forEach((btn) => press(btn, btn.dataset.themeChoice === prefs.theme));
    $$('[data-board-theme]').forEach((btn) => press(btn, btn.dataset.boardTheme === prefs.boardTheme));
    $$('[data-piece-style]').forEach((btn) => press(btn, btn.dataset.pieceStyle === prefs.pieceStyle));
    $$('[data-board-flip]').forEach((btn) => press(btn, btn.dataset.boardFlip === prefs.boardFlip));
    $$('[data-timer-pref]').forEach((btn) => press(btn, Number(btn.dataset.timerPref) === Number(prefs.timerPref)));
    const sound = $('#toggle-sound');
    if (sound) sound.checked = !!prefs.soundEnabled;
    const anim = $('#toggle-animations');
    if (anim) anim.checked = !!prefs.animationsEnabled;
  }

  /* ---------------------------------------------------------------------- */
  /* Save status                                                            */
  /* ---------------------------------------------------------------------- */

  function renderStatus(kind, text, note) {
    const el = $('#save-status');
    const label = $('#save-status-text');
    const noteEl = $('#save-status-note');
    if (!el || !label) return;
    el.className = `save-status${kind === 'saving' ? ' saving' : kind === 'error' ? ' error' : ''}`;
    if (kind === 'saving') {
      el.firstElementChild.innerHTML = '<span class="spinner"></span>';
    } else {
      el.firstElementChild.innerHTML = icon(kind === 'error' ? 'alert' : 'check', 16);
    }
    label.textContent = text;
    if (noteEl && note) noteEl.textContent = note;
  }

  function applyAndSave(partial, options = {}) {
    const before = CM.getPrefs();
    // Update the UI immediately (theme, board, pieces, animations).
    CM.setPrefs(partial);
    syncControls();
    state.saveSeq += 1;
    const seq = state.saveSeq;
    state.pendingSaves += 1;
    renderStatus('saving', 'Saving...', 'Syncing your preferences to your ChessMaster account.');

    state.saveQueue = state.saveQueue
      .catch(() => {})
      .then(() => CM.persistPrefs(partial))
      .then(() => {
        state.pendingSaves = Math.max(0, state.pendingSaves - 1);
        if (seq === state.saveSeq && state.pendingSaves === 0) {
          renderStatus('saved', 'All changes saved', 'Your preferences are stored in this browser and on your account.');
          if (options.toast) toast(options.toast, 'success');
        }
        // Server may normalise values; resync quietly without triggering saves.
        syncControls();
      })
      .catch((err) => {
        state.pendingSaves = Math.max(0, state.pendingSaves - 1);
        if (seq === state.saveSeq) {
          renderStatus('error', 'Could not save changes', `${err.message || 'The network request failed.'} Your change still applies in this browser - click any option again to retry, or check your connection.`);
          toast(err.message || 'Could not save your settings.', 'error');
          CM.Sound.play('error');
        }
      });
    return state.saveQueue;
  }

  /* ---------------------------------------------------------------------- */
  /* Bindings                                                               */
  /* ---------------------------------------------------------------------- */

  function bindUi() {
    const themeWrap = $('#theme-choices');
    if (themeWrap) {
      themeWrap.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-theme-choice]');
        if (!btn) return;
        const theme = btn.dataset.themeChoice === 'light' ? 'light' : 'dark';
        if (CM.getPrefs().theme === theme) return;
        CM.Sound.play('select');
        applyAndSave({ theme });
      });
    }

    const boardWrap = $('#board-themes');
    if (boardWrap) {
      boardWrap.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-board-theme]');
        if (!btn) return;
        const boardTheme = btn.dataset.boardTheme;
        if (CM.getPrefs().boardTheme === boardTheme) return;
        CM.Sound.play('select');
        applyAndSave({ boardTheme });
      });
    }

    const pieceWrap = $('#piece-styles');
    if (pieceWrap) {
      pieceWrap.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-piece-style]');
        if (!btn) return;
        const pieceStyle = btn.dataset.pieceStyle;
        if (CM.getPrefs().pieceStyle === pieceStyle) return;
        CM.Sound.play('select');
        applyAndSave({ pieceStyle });
      });
    }

    const sound = $('#toggle-sound');
    if (sound) {
      sound.addEventListener('change', () => {
        const enabled = sound.checked;
        if (enabled) CM.Sound.play('select');
        CM.setPrefs({ soundEnabled: enabled });
        syncControls();
        if (enabled) {
          // Preview after enabling so the player hears what they just turned on.
          setTimeout(() => CM.Sound.play('success'), 60);
        }
        applyAndSave({ soundEnabled: enabled });
      });
    }

    const anim = $('#toggle-animations');
    if (anim) {
      anim.addEventListener('change', () => {
        const enabled = anim.checked;
        applyAndSave({ animationsEnabled: enabled });
        if (enabled) {
          // Brief visual confirmation on the live preview board.
          const demo = $('[data-demo-board]');
          if (demo) {
            demo.classList.remove('preview-pulse');
            void demo.offsetWidth;
            demo.classList.add('preview-pulse');
          }
        }
      });
    }

    const flipWrap = $('#flip-options');
    if (flipWrap) {
      flipWrap.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-board-flip]');
        if (!btn) return;
        const boardFlip = btn.dataset.boardFlip;
        if (CM.getPrefs().boardFlip === boardFlip) return;
        CM.Sound.play('select');
        applyAndSave({ boardFlip });
      });
    }

    const timerWrap = $('#timer-options');
    if (timerWrap) {
      timerWrap.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-timer-pref]');
        if (!btn) return;
        const timerPref = Number(btn.dataset.timerPref);
        if (Number(CM.getPrefs().timerPref) === timerPref) return;
        CM.Sound.play('select');
        applyAndSave({ timerPref });
      });
    }

    const resetBtn = $('#reset-defaults-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', async () => {
        resetBtn.disabled = true;
        CM.setPrefs({ ...DEFAULTS });
        syncControls();
        CM.Sound.play('success');
        await applyAndSave({ ...DEFAULTS }, { toast: 'Settings reset to defaults.' });
        resetBtn.disabled = false;
      });
    }

    const avatarLink = $('#topbar-avatar');
    const paintAvatar = (user) => {
      if (avatarLink && user) avatarLink.innerHTML = avatarHtml(user, 'sm');
    };
    document.addEventListener('cm:user-loaded', (event) => {
      const detail = event.detail;
      if (detail && detail.user) paintAvatar(detail.user);
      // Server settings have just been applied; mirror them in the controls.
      syncControls();
    });
    CM.getMe().then((data) => {
      if (data && data.user) paintAvatar(data.user);
      syncControls();
    }).catch(() => {});

    document.addEventListener('cm:prefs-changed', (event) => {
      // Keep the controls in sync when the theme toggle button or another tab changes prefs.
      if (event.detail && event.detail.fromServer) syncControls();
    });

    // Cross-tab sync: auth.js writes cm_prefs to localStorage; reflect external changes here.
    window.addEventListener('storage', (event) => {
      if (event.key !== 'cm_prefs') return;
      let incoming;
      try { incoming = JSON.parse(event.newValue || '{}'); } catch (err) { return; }
      if (incoming && typeof incoming === 'object' && !state.pendingSaves) {
        CM.setPrefs(incoming);
        syncControls();
      }
    });

    // Escape key is handled globally by the sidebar.
    window.addEventListener('beforeunload', () => {
      // Nothing to flush: every change is persisted immediately and serialized.
    });
  }

  function init() {
    syncControls();
    bindUi();
    renderStatus('saved', 'All changes saved', 'Your preferences are stored in this browser and on your account.');
    // Sanity: if something failed to initialise, reveal it instead of silently breaking.
    if (!window.ChessMaster) {
      document.body.insertAdjacentHTML('afterbegin', `<div class="game-alert" style="margin:1rem">${escapeHtml('Settings could not initialise: shared script failed to load.')}</div>`);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
