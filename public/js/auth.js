/*
 * ChessMaster shared front-end runtime:
 * preferences/themes, API client, sounds, toasts, sidebar shell, auth forms,
 * password toggles and the reusable game replay viewer.
 */
(function () {
  'use strict';

  const PREFS_KEY = 'cm_prefs';
  const DEFAULT_PREFS = {
    theme: 'dark',
    boardTheme: 'green',
    pieceStyle: 'classic',
    soundEnabled: true,
    animationsEnabled: true,
    boardFlip: 'auto',
    timerPref: 5
  };
  const TIME_CONTROLS = [1, 3, 5, 10, 15];
  const AVATAR_GLYPHS = { king: '\u265A', queen: '\u265B', rook: '\u265C', bishop: '\u265D', knight: '\u265E', pawn: '\u265F' };
  const AVATAR_COLORS = ['emerald', 'gold', 'crimson', 'ocean', 'violet', 'slate'];
  const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const AUTH_PAGES = ['/dashboard', '/game', '/profile', '/settings'];

  let prefs = loadLocalPrefs();
  let meCache = null;
  let mePromise = null;
  let viewer = null;

  /* ---------------------------------------------------------------------- */
  /* Basic helpers                                                          */
  /* ---------------------------------------------------------------------- */

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function icon(name, size = 20) {
    const s = Number(size) || 20;
    return `<svg class="icon" width="${s}" height="${s}" aria-hidden="true" focusable="false"><use href="/assets/icons/sprite.svg#i-${escapeHtml(name)}"></use></svg>`;
  }

  function hydrateIcons(root = document) {
    root.querySelectorAll('[data-icon]').forEach((el) => {
      if (el.dataset.iconReady === '1') return;
      el.innerHTML = icon(el.dataset.icon, Number(el.dataset.iconSize) || 18);
      el.dataset.iconReady = '1';
    });
  }

  function debounce(fn, delay) {
    let timer = null;
    return function debounced(...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), delay);
    };
  }

  function formatDateTime(ts) {
    if (!ts) return '\u2014';
    const d = new Date(ts);
    const now = new Date();
    const opts = { month: 'short', day: 'numeric' };
    if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
    return `${d.toLocaleDateString(undefined, opts)}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  }

  function reasonLabel(reason) {
    const map = {
      checkmate: 'Checkmate', timeout: 'Time out', resignation: 'Resignation', stalemate: 'Stalemate',
      threefold_repetition: 'Threefold repetition', insufficient_material: 'Insufficient material',
      fifty_move_rule: 'Fifty-move rule', agreement: 'Draw by agreement', draw: 'Draw'
    };
    return map[reason] || 'Game over';
  }

  function normalizeAvatarColor(color) {
    return AVATAR_COLORS.includes(color) ? color : 'slate';
  }

  function avatarHtml(user, size = 'md') {
    const u = user || {};
    const avatar = AVATAR_GLYPHS[u.avatar] ? u.avatar : 'knight';
    const color = normalizeAvatarColor(u.avatarColor || u.avatar_color);
    return `<span class="avatar av-${color} avatar-${escapeHtml(size)}" aria-hidden="true"><span class="avatar-glyph">${AVATAR_GLYPHS[avatar]}</span></span>`;
  }

  function displayNameOf(user) {
    if (!user) return 'Player';
    return user.displayName || user.display_name || user.username || 'Player';
  }

  /* ---------------------------------------------------------------------- */
  /* API helper                                                             */
  /* ---------------------------------------------------------------------- */

  async function api(url, options = {}) {
    const { method = 'GET', body, headers = {} } = options;
    const opts = { method, credentials: 'same-origin', headers: { Accept: 'application/json', ...headers } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(url, opts);
    } catch (networkErr) {
      const err = new Error('Network error. Check your connection and try again.');
      err.network = true;
      throw err;
    }
    let data = null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      try { data = await res.json(); } catch (e) { data = null; }
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status}).`);
      err.status = res.status;
      err.field = data && data.field;
      if (res.status === 401 && AUTH_PAGES.includes(window.location.pathname) && !url.includes('/auth/login') && !url.includes('/auth/signup')) {
        setTimeout(() => {
          window.location.href = '/login?next=' + encodeURIComponent(window.location.pathname + window.location.search);
        }, 600);
      }
      throw err;
    }
    return data;
  }

  /* ---------------------------------------------------------------------- */
  /* Preferences / themes                                                   */
  /* ---------------------------------------------------------------------- */

  function sanitizePrefs(input) {
    const src = input && typeof input === 'object' ? input : {};
    const out = { ...DEFAULT_PREFS };
    out.theme = src.theme === 'light' ? 'light' : 'dark';
    out.boardTheme = ['green', 'brown', 'blue', 'slate'].includes(src.boardTheme) ? src.boardTheme : 'green';
    out.pieceStyle = ['classic', 'outline', 'neon'].includes(src.pieceStyle) ? src.pieceStyle : 'classic';
    out.soundEnabled = src.soundEnabled !== false;
    out.animationsEnabled = src.animationsEnabled !== false;
    out.boardFlip = ['white', 'black', 'auto'].includes(src.boardFlip) ? src.boardFlip : 'auto';
    out.timerPref = TIME_CONTROLS.includes(Number(src.timerPref)) ? Number(src.timerPref) : 5;
    return out;
  }

  function loadLocalPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return sanitizePrefs(raw);
    } catch (err) {
      return { ...DEFAULT_PREFS };
    }
  }

  function saveLocalPrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (err) { /* storage can be unavailable */ }
  }

  function applyPrefsToDocument() {
    const root = document.documentElement;
    root.dataset.theme = prefs.theme;
    root.dataset.board = prefs.boardTheme;
    root.dataset.pieces = prefs.pieceStyle;
    root.dataset.animations = prefs.animationsEnabled ? 'on' : 'off';
    root.dataset.sound = prefs.soundEnabled ? 'on' : 'off';
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      btn.innerHTML = icon(prefs.theme === 'dark' ? 'sun' : 'moon', 19);
      const label = prefs.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
    });
  }

  function isAuthPage() {
    return AUTH_PAGES.includes(window.location.pathname);
  }

  function setPrefs(partial, options = {}) {
    const { persist = false, silent = true } = options;
    const previous = { ...prefs };
    prefs = sanitizePrefs({ ...prefs, ...partial });
    saveLocalPrefs();
    applyPrefsToDocument();
    document.dispatchEvent(new CustomEvent('cm:prefs-changed', { detail: { ...prefs, previous } }));
    if (persist && isAuthPage()) {
      const body = {};
      Object.keys(partial).forEach((key) => {
        if (key in prefs && key !== 'previous') body[key] = prefs[key];
      });
      return persistPrefs(body);
    }
    return Promise.resolve(prefs);
  }

  async function persistPrefs(partial) {
    const clean = sanitizePrefs({ ...prefs, ...partial });
    const body = {};
    Object.keys(partial).forEach((key) => { if (key in clean) body[key] = clean[key]; });
    const data = await api('/api/settings', { method: 'PATCH', body });
    if (data && data.settings) {
      prefs = sanitizePrefs(data.settings);
      saveLocalPrefs();
      applyPrefsToDocument();
    }
    return data.settings;
  }

  function applyServerSettings(serverSettings) {
    if (!serverSettings) return;
    prefs = sanitizePrefs(serverSettings);
    saveLocalPrefs();
    applyPrefsToDocument();
    document.dispatchEvent(new CustomEvent('cm:prefs-changed', { detail: { ...prefs, fromServer: true } }));
  }

  /* ---------------------------------------------------------------------- */
  /* Toasts                                                                 */
  /* ---------------------------------------------------------------------- */

  function toast(message, type = 'info', timeout = 3800) {
    let stack = document.getElementById('toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toast-stack';
      stack.className = 'toast-stack';
      stack.setAttribute('aria-live', 'polite');
      document.body.appendChild(stack);
    }
    const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : type === 'warning' ? 'alert' : 'info';
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.innerHTML = `<span class="toast-icon">${icon(iconName, 18)}</span><span class="toast-text"></span><button type="button" class="toast-close" aria-label="Dismiss notification">${icon('close', 15)}</button>`;
    el.querySelector('.toast-text').textContent = String(message == null ? '' : message);
    stack.appendChild(el);
    const remove = () => {
      if (!el.isConnected) return;
      el.classList.add('toast-out');
      setTimeout(() => el.remove(), 220);
    };
    el.querySelector('.toast-close').addEventListener('click', remove);
    const timer = setTimeout(remove, timeout);
    el.addEventListener('mouseenter', () => clearTimeout(timer), { once: true });
  }

  /* ---------------------------------------------------------------------- */
  /* Sound engine (Web Audio, no external files)                            */
  /* ---------------------------------------------------------------------- */

  const Sound = {
    ctx: null,
    ensure() {
      if (!prefs.soundEnabled) return null;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) this.ctx = new AudioCtx();
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    },
    tone(ctx, freq, startOffset, duration, type = 'sine', volume = 0.06, endFreq = null) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + startOffset;
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), start + duration);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.03);
    },
    play(kind) {
      if (!prefs.soundEnabled) return;
      const ctx = this.ensure();
      if (!ctx) return;
      try {
        switch (kind) {
          case 'select':
            this.tone(ctx, 300, 0, 0.045, 'sine', 0.025);
            break;
          case 'move':
            this.tone(ctx, 420, 0, 0.075, 'sine', 0.075, 300);
            this.tone(ctx, 640, 0.01, 0.04, 'triangle', 0.02);
            break;
          case 'capture':
            this.tone(ctx, 250, 0, 0.11, 'triangle', 0.11, 120);
            this.tone(ctx, 170, 0.03, 0.12, 'sawtooth', 0.035, 80);
            break;
          case 'check':
            this.tone(ctx, 740, 0, 0.11, 'triangle', 0.085);
            this.tone(ctx, 988, 0.11, 0.14, 'triangle', 0.085);
            break;
          case 'checkmate':
            this.tone(ctx, 523.25, 0, 0.14, 'triangle', 0.08);
            this.tone(ctx, 659.25, 0.13, 0.14, 'triangle', 0.08);
            this.tone(ctx, 783.99, 0.26, 0.16, 'triangle', 0.085);
            this.tone(ctx, 1046.5, 0.4, 0.34, 'triangle', 0.09);
            break;
          case 'gameover':
            this.tone(ctx, 392, 0, 0.18, 'sine', 0.075);
            this.tone(ctx, 311, 0.16, 0.25, 'sine', 0.075);
            break;
          case 'notify':
            this.tone(ctx, 660, 0, 0.1, 'sine', 0.065);
            this.tone(ctx, 880, 0.1, 0.16, 'sine', 0.065);
            break;
          case 'success':
            this.tone(ctx, 523.25, 0, 0.1, 'sine', 0.06);
            this.tone(ctx, 659.25, 0.09, 0.1, 'sine', 0.06);
            this.tone(ctx, 783.99, 0.18, 0.18, 'sine', 0.06);
            break;
          case 'error':
            this.tone(ctx, 210, 0, 0.16, 'sawtooth', 0.045, 150);
            break;
          case 'tick':
            this.tone(ctx, 900, 0, 0.03, 'square', 0.025);
            break;
          default:
            this.tone(ctx, 440, 0, 0.08, 'sine', 0.05);
        }
      } catch (err) { /* audio failures should never break gameplay */ }
    }
  };

  /* ---------------------------------------------------------------------- */
  /* Button / form helpers                                                  */
  /* ---------------------------------------------------------------------- */

  function setButtonLoading(btn, loading, loadingText) {
    if (!btn) return;
    if (loading) {
      if (!btn.dataset.originalHtml) btn.dataset.originalHtml = btn.innerHTML;
      btn.disabled = true;
      btn.classList.add('is-loading');
      const text = loadingText || btn.dataset.loadingText || 'Please wait...';
      btn.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span><span>${escapeHtml(text)}</span>`;
    } else {
      btn.disabled = false;
      btn.classList.remove('is-loading');
      if (btn.dataset.originalHtml) {
        btn.innerHTML = btn.dataset.originalHtml;
        delete btn.dataset.originalHtml;
      }
    }
  }

  function showFormMessage(el, message, type = 'error') {
    if (!el) return;
    el.hidden = false;
    el.className = `form-message form-message-${type}`;
    const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'info';
    el.innerHTML = `<span class="form-message-icon">${icon(iconName, 18)}</span><span class="form-message-text"></span>`;
    el.querySelector('.form-message-text').textContent = message;
  }

  function clearFormMessage(el) {
    if (!el) return;
    el.hidden = true;
    el.innerHTML = '';
  }

  /* ---------------------------------------------------------------------- */
  /* Sidebar shell                                                          */
  /* ---------------------------------------------------------------------- */

  const NAV_ITEMS = [
    { key: 'home', label: 'Home', icon: 'home', href: '/dashboard#home', section: 'Arena' },
    { key: 'play', label: 'Play', icon: 'play', href: '/dashboard#play' },
    { key: 'puzzles', label: 'Puzzles', icon: 'puzzle', href: '/dashboard#puzzles' },
    { key: 'learn', label: 'Learn', icon: 'book', href: '/dashboard#learn' },
    { key: 'watch', label: 'Watch', icon: 'eye', href: '/dashboard#watch' },
    { key: 'leaderboard', label: 'Leaderboard', icon: 'trophy', href: '/dashboard#leaderboard' },
    { key: 'friends', label: 'Friends', icon: 'users', href: '/dashboard#friends' },
    { key: 'profile', label: 'Profile', icon: 'user', href: '/profile', section: 'Account' },
    { key: 'settings', label: 'Settings', icon: 'settings', href: '/settings' }
  ];

  function mountSidebar(activeKey) {
    const root = document.getElementById('app-sidebar');
    if (!root) return;
    let html = `
      <div class="sidebar-head">
        <a class="brand" href="/dashboard" aria-label="ChessMaster dashboard">
          <img src="/assets/images/logo.svg" alt="" class="brand-logo" width="42" height="42">
          <span class="brand-text"><span class="brand-name">ChessMaster</span><span class="brand-tag">Online Chess Arena</span></span>
        </a>
        <button type="button" class="icon-btn sidebar-close" data-sidebar-close aria-label="Close navigation">${icon('close', 20)}</button>
      </div>
      <nav class="side-nav" aria-label="Primary navigation">`;
    let lastSection = null;
    for (const item of NAV_ITEMS) {
      if (item.section && item.section !== lastSection) {
        html += `<p class="nav-label">${escapeHtml(item.section)}</p>`;
        lastSection = item.section;
      }
      html += `<a class="nav-item${item.key === activeKey ? ' active' : ''}" href="${item.href}" data-nav-key="${item.key}"${item.key === activeKey ? ' aria-current="page"' : ''}>${icon(item.icon, 19)}<span>${escapeHtml(item.label)}</span></a>`;
    }
    html += `
        <button type="button" class="nav-item nav-logout" data-logout>${icon('logout', 19)}<span>Logout</span></button>
      </nav>
      <div class="sidebar-foot">
        <a class="sidebar-user" id="sidebar-user" href="/profile" aria-label="Open your profile">
          <span class="avatar avatar-sm av-emerald"><span class="avatar-glyph">\u265E</span></span>
          <span class="sidebar-user-info"><span class="sidebar-user-name">Loading profile...</span><span class="sidebar-user-meta">ChessMaster player</span></span>
        </a>
      </div>`;
    root.innerHTML = html;

    let backdrop = document.querySelector('.sidebar-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 'sidebar-backdrop';
      backdrop.setAttribute('data-sidebar-close', '');
      document.body.appendChild(backdrop);
    }
  }

  function renderSidebarUser(user, stats) {
    const el = document.getElementById('sidebar-user');
    if (!el || !user) return;
    const rating = stats && stats.rating != null ? stats.rating : user.rating;
    el.innerHTML = `${avatarHtml(user, 'sm')}<span class="sidebar-user-info"><span class="sidebar-user-name">${escapeHtml(displayNameOf(user))}</span><span class="sidebar-user-meta"><span class="rating-dot"></span>${escapeHtml(String(rating))} rating</span></span>`;
  }

  function setActiveNav(key) {
    document.querySelectorAll('#app-sidebar [data-nav-key]').forEach((el) => {
      const active = el.dataset.navKey === key;
      el.classList.toggle('active', active);
      if (active) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
    });
  }

  function closeSidebar() {
    document.body.classList.remove('sidebar-open');
  }

  /* ---------------------------------------------------------------------- */
  /* Auth state                                                             */
  /* ---------------------------------------------------------------------- */

  async function getMe(force = false) {
    if (meCache && !force) return meCache;
    if (!mePromise || force) {
      mePromise = api('/api/auth/me').then((data) => {
        meCache = data;
        if (data.user && data.user.settings) applyServerSettings(data.user.settings);
        renderSidebarUser(data.user, data.stats);
        document.dispatchEvent(new CustomEvent('cm:user-loaded', { detail: data }));
        return data;
      }).catch((err) => {
        mePromise = null;
        throw err;
      });
    }
    return mePromise;
  }

  /* ---------------------------------------------------------------------- */
  /* Auth pages                                                             */
  /* ---------------------------------------------------------------------- */

  function initPasswordToggles() {
    document.querySelectorAll('[data-password-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const wrap = btn.closest('.input-wrap');
        const input = wrap ? wrap.querySelector('input') : document.getElementById(btn.dataset.target || '');
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.innerHTML = icon(show ? 'eye-off' : 'eye', 19);
        btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        btn.setAttribute('aria-pressed', show ? 'true' : 'false');
      });
    });
  }

  function fieldError(form, fieldName, message) {
    const fields = form.querySelectorAll('.form-message');
    fields.forEach((el) => { if (el.id !== 'form-global-message') el.hidden = true; });
    let el = form.querySelector(`[data-error-for="${fieldName}"]`);
    if (!el) el = form.querySelector('#form-global-message');
    if (!el) return;
    showFormMessage(el, message, 'error');
    const input = form.querySelector(`[name="${fieldName}"]`);
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      input.addEventListener('input', () => input.removeAttribute('aria-invalid'), { once: true });
    }
  }

  function initLoginForm() {
    const form = document.getElementById('login-form');
    if (!form) return;
    const globalMessage = document.getElementById('form-global-message');
    const params = new URLSearchParams(window.location.search);
    if (params.get('registered') === '1') {
      showFormMessage(globalMessage, 'Account created successfully. Sign in to enter the arena.', 'success');
    }
    if (params.get('username')) form.login.value = params.get('username');
    if (params.get('next') && params.get('next').startsWith('/') && !params.get('next').startsWith('//')) {
      form.dataset.next = params.get('next');
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearFormMessage(globalMessage);
      const login = form.login.value.trim();
      const password = form.password.value;
      if (!login) return fieldError(form, 'login', 'Enter your username or email.');
      if (!password) return fieldError(form, 'password', 'Enter your password.');
      const btn = form.querySelector('button[type="submit"]');
      setButtonLoading(btn, true, 'Signing in...');
      try {
        const data = await api('/api/auth/login', { method: 'POST', body: { login, password, remember: form.remember.checked } });
        if (data.user && data.user.settings) applyServerSettings(data.user.settings);
        meCache = { user: data.user };
        Sound.play('success');
        toast(data.message || 'Signed in successfully.', 'success');
        const next = form.dataset.next;
        setTimeout(() => { window.location.href = next || '/dashboard'; }, 350);
      } catch (err) {
        setButtonLoading(btn, false);
        showFormMessage(globalMessage, err.message, 'error');
        Sound.play('error');
      }
    });
  }

  function initSignupForm() {
    const form = document.getElementById('signup-form');
    if (!form) return;
    const globalMessage = document.getElementById('form-global-message');
    const rules = {
      fullName: (v) => /^[\p{L}\p{M}][\p{L}\p{M}' .-]*$/u.test(v) && v.length >= 2 && v.length <= 60,
      username: (v) => /^[A-Za-z0-9_]{3,20}$/.test(v),
      email: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v),
      password: (v) => v.length >= 8 && v.length <= 72 && /[A-Za-z]/.test(v) && /\d/.test(v)
    };

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearFormMessage(globalMessage);
      const fullName = form.fullName.value.trim().replace(/\s+/g, ' ');
      const username = form.username.value.trim();
      const email = form.email.value.trim();
      const password = form.password.value;
      const confirmPassword = form.confirmPassword.value;

      if (!rules.fullName(fullName)) return fieldError(form, 'fullName', 'Enter your full name (2-60 valid characters).');
      if (!rules.username(username)) return fieldError(form, 'username', 'Username must be 3-20 letters, numbers or underscores.');
      if (!rules.email(email)) return fieldError(form, 'email', 'Enter a valid email address.');
      if (!rules.password(password)) return fieldError(form, 'password', 'Use 8-72 characters with at least one letter and one number.');
      if (password !== confirmPassword) return fieldError(form, 'confirmPassword', 'Passwords do not match.');

      const btn = form.querySelector('button[type="submit"]');
      setButtonLoading(btn, true, 'Creating account...');
      try {
        const data = await api('/api/auth/signup', { method: 'POST', body: { fullName, username, email, password, confirmPassword } });
        showFormMessage(globalMessage, data.message || 'Account created! Redirecting to sign in...', 'success');
        Sound.play('success');
        form.querySelectorAll('input').forEach((input) => { input.disabled = true; });
        btn.innerHTML = `${icon('check', 18)}<span>Account created</span>`;
        setTimeout(() => {
          window.location.href = `/login?registered=1&username=${encodeURIComponent(data.username || username)}`;
        }, 1200);
      } catch (err) {
        setButtonLoading(btn, false);
        if (err.field) fieldError(form, err.field, err.message);
        else showFormMessage(globalMessage, err.message, 'error');
        Sound.play('error');
      }
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Game replay viewer                                                     */
  /* ---------------------------------------------------------------------- */

  function ensureViewerModal() {
    if (viewer && viewer.modal) return viewer.modal;
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.id = 'game-viewer-modal';
    modal.hidden = true;
    modal.innerHTML = `
      <section class="modal viewer-modal" role="dialog" aria-modal="true" aria-labelledby="viewer-title">
        <div id="viewer-body"></div>
      </section>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeGameViewer();
      const closeBtn = event.target.closest('[data-viewer-close]');
      if (closeBtn) closeGameViewer();
      const moveBtn = event.target.closest('[data-viewer-index]');
      if (moveBtn && viewer) renderViewer(Number(moveBtn.dataset.viewerIndex));
      const nav = event.target.closest('[data-viewer-nav]');
      if (nav && viewer && viewer.game) {
        const action = nav.dataset.viewerNav;
        const max = viewer.game.moves.length;
        if (action === 'first') renderViewer(0);
        else if (action === 'prev') renderViewer(viewer.index - 1);
        else if (action === 'next') renderViewer(viewer.index + 1);
        else if (action === 'last') renderViewer(max);
      }
    });
    viewer = { modal, board: null, game: null, index: 0, body: modal.querySelector('#viewer-body') };
    document.addEventListener('keydown', (event) => {
      if (!viewer || viewer.modal.hidden) return;
      if (event.key === 'Escape') { event.preventDefault(); closeGameViewer(); return; }
      if (!viewer.game) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); renderViewer(viewer.index - 1); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); renderViewer(viewer.index + 1); }
      else if (event.key === 'Home') { event.preventDefault(); renderViewer(0); }
      else if (event.key === 'End') { event.preventDefault(); renderViewer(viewer.game.moves.length); }
    });
    return modal;
  }

  function closeGameViewer() {
    if (!viewer) return;
    viewer.modal.hidden = true;
    viewer.game = null;
    document.body.classList.remove('modal-open');
  }

  async function openGameViewer(gameId) {
    const modal = ensureViewerModal();
    modal.hidden = false;
    document.body.classList.add('modal-open');
    viewer.game = null;
    viewer.board = null;
    viewer.body.innerHTML = `<div class="viewer-loading"><span class="spinner"></span><p>Loading game...</p></div>`;
    try {
      const data = await api(`/api/games/${encodeURIComponent(gameId)}`);
      const game = data.game;
      viewer.game = game;
      viewer.index = 0;
      viewer.body.innerHTML = `
        <div class="viewer-layout">
          <div class="viewer-board-col">
            <div class="board-frame"><div id="viewer-board"></div></div>
            <div class="viewer-nav">
              <button type="button" class="btn btn-secondary btn-icon" data-viewer-nav="first" aria-label="First position">${icon('chevrons-left', 18)}</button>
              <button type="button" class="btn btn-secondary btn-icon" data-viewer-nav="prev" aria-label="Previous move">${icon('chevron-left', 18)}</button>
              <span class="viewer-counter" id="viewer-counter">Start</span>
              <button type="button" class="btn btn-secondary btn-icon" data-viewer-nav="next" aria-label="Next move">${icon('chevron-right', 18)}</button>
              <button type="button" class="btn btn-secondary btn-icon" data-viewer-nav="last" aria-label="Final position">${icon('chevrons-right', 18)}</button>
            </div>
          </div>
          <div class="viewer-info-col">
            <div class="viewer-head">
              <div>
                <p class="eyebrow">Game replay</p>
                <h2 id="viewer-title">${escapeHtml(displayNameOf(game.white))} vs ${escapeHtml(displayNameOf(game.black))}</h2>
                <p class="muted small">${game.timeControl} min game &middot; ${escapeHtml(formatDateTime(game.startedAt))} &middot; Room ${escapeHtml(game.roomCode)}</p>
              </div>
              <button type="button" class="icon-btn" data-viewer-close aria-label="Close replay">${icon('close', 20)}</button>
            </div>
            <div class="viewer-summary">
              <div class="viewer-result">${icon('trophy', 18)}<span>${escapeHtml(game.resultLabel)}</span></div>
              <div class="viewer-meta-row">
                <span>${icon('clock', 15)} ${escapeHtml(formatDuration(game.durationMs))}</span>
                <span>${icon('bar-chart', 15)} ${game.moves.length} moves</span>
                <span>${icon('lock', 15)} ${game.isPrivate ? 'Private' : 'Arena game'}</span>
              </div>
              <div class="viewer-players">
                <div class="viewer-player">${avatarHtml(game.white, 'sm')}<span><strong>${escapeHtml(displayNameOf(game.white))}</strong><small>White${game.white.ratingDelta ? ` &middot; ${game.white.ratingDelta > 0 ? '+' : ''}${game.white.ratingDelta} rating` : ''}</small></span></div>
                <span class="viewer-vs">vs</span>
                <div class="viewer-player">${avatarHtml(game.black, 'sm')}<span><strong>${escapeHtml(displayNameOf(game.black))}</strong><small>Black${game.black.ratingDelta ? ` &middot; ${game.black.ratingDelta > 0 ? '+' : ''}${game.black.ratingDelta} rating` : ''}</small></span></div>
              </div>
            </div>
            <div class="viewer-moves-head"><span>Move list</span><span class="muted small" id="viewer-move-count">${game.moves.length} moves</span></div>
            <div class="viewer-moves" id="viewer-moves"></div>
          </div>
        </div>`;

      const boardEl = viewer.body.querySelector('#viewer-board');
      viewer.board = new window.ChessBoardUI(boardEl, {
        orientation: game.viewerColor === 'black' ? 'black' : 'white',
        interactive: false,
        animate: prefs.animationsEnabled,
        coordinates: true
      });
      viewer.board.setPosition(game.initialFen);

      const moveList = viewer.body.querySelector('#viewer-moves');
      let movesHtml = `<button type="button" class="move-cell move-start" data-viewer-index="0">Start position</button>`;
      game.moves.forEach((move, index) => {
        const number = move.color === 'w' ? `${Math.floor(index / 2) + 1}.` : '';
        movesHtml += `<button type="button" class="move-cell ${move.color === 'w' ? 'move-white' : 'move-black'}" data-viewer-index="${index + 1}"><span class="move-no">${number}</span>${escapeHtml(move.san)}</button>`;
      });
      moveList.innerHTML = movesHtml;
      renderViewer(0);
    } catch (err) {
      viewer.body.innerHTML = `<div class="viewer-error"><span class="viewer-error-icon">${icon('alert', 30)}</span><h2>Unable to load game</h2><p>${escapeHtml(err.message)}</p><button type="button" class="btn btn-primary" data-viewer-close>Close</button></div>`;
    }
  }

  function renderViewer(index) {
    if (!viewer || !viewer.game || !viewer.board) return;
    const game = viewer.game;
    const max = game.moves.length;
    const next = Math.max(0, Math.min(max, Number(index) || 0));
    const previous = viewer.index;
    const fen = next === 0 ? game.initialFen : game.moves[next - 1].fen;
    const lastMove = next > 0 ? game.moves[next - 1] : null;
    viewer.board.setPosition(fen, { animateMove: next > previous && lastMove ? { from: lastMove.from, to: lastMove.to } : null });
    viewer.board.setHighlights({ lastMove: lastMove ? { from: lastMove.from, to: lastMove.to } : null });
    viewer.index = next;

    const counter = viewer.body.querySelector('#viewer-counter');
    if (counter) counter.textContent = next === 0 ? 'Start' : `${next} / ${max}`;
    viewer.body.querySelectorAll('[data-viewer-index]').forEach((el) => {
      const active = Number(el.dataset.viewerIndex) === next;
      el.classList.toggle('active', active);
      if (active) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
    });
    const first = viewer.body.querySelector('[data-viewer-nav="first"]');
    const prev = viewer.body.querySelector('[data-viewer-nav="prev"]');
    const nextBtn = viewer.body.querySelector('[data-viewer-nav="next"]');
    const last = viewer.body.querySelector('[data-viewer-nav="last"]');
    if (first) first.disabled = next === 0;
    if (prev) prev.disabled = next === 0;
    if (nextBtn) nextBtn.disabled = next === max;
    if (last) last.disabled = next === max;
    const activeCell = viewer.body.querySelector('.move-cell.active');
    if (activeCell && typeof activeCell.scrollIntoView === 'function') activeCell.scrollIntoView({ block: 'nearest' });
  }

  /* ---------------------------------------------------------------------- */
  /* Global event bindings                                                  */
  /* ---------------------------------------------------------------------- */

  function bindGlobalEvents() {
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = prefs.theme === 'dark' ? 'light' : 'dark';
        setPrefs({ theme: next }, { persist: true }).catch((err) => toast(err.message, 'error'));
      });
    });

    document.addEventListener('click', (event) => {
      const openBtn = event.target.closest('[data-sidebar-toggle]');
      if (openBtn) {
        document.body.classList.toggle('sidebar-open');
        return;
      }
      const closeBtn = event.target.closest('[data-sidebar-close]');
      if (closeBtn) {
        closeSidebar();
        return;
      }
      if (event.target.closest('#app-sidebar a.nav-item')) closeSidebar();
      const logoutBtn = event.target.closest('[data-logout]');
      if (logoutBtn) {
        event.preventDefault();
        if (logoutBtn.dataset.busy === '1') return;
        logoutBtn.dataset.busy = '1';
        document.dispatchEvent(new CustomEvent('cm:before-logout'));
        api('/api/auth/logout', { method: 'POST' }).catch(() => {}).finally(() => {
          window.location.href = '/login';
        });
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeSidebar();
    });
  }

  function initDemoBoards() {
    if (!window.ChessBoardUI) return;
    document.querySelectorAll('[data-demo-board]').forEach((el) => {
      if (el.dataset.boardReady === '1') return;
      const board = new window.ChessBoardUI(el, {
        orientation: el.dataset.orientation === 'black' ? 'black' : 'white',
        interactive: false,
        animate: false,
        coordinates: el.dataset.coordinates !== 'false'
      });
      board.setPosition(el.dataset.fen || INITIAL_FEN);
      if (el.dataset.lastFrom && el.dataset.lastTo) {
        board.setHighlights({ lastMove: { from: el.dataset.lastFrom, to: el.dataset.lastTo } });
      }
      el.dataset.boardReady = '1';
    });
  }

  async function init() {
    applyPrefsToDocument();
    hydrateIcons(document);
    bindGlobalEvents();
    initPasswordToggles();
    initLoginForm();
    initSignupForm();
    initDemoBoards();

    const sidebarEl = document.getElementById('app-sidebar');
    if (sidebarEl) {
      mountSidebar(document.body.dataset.page || '');
      try {
        await getMe();
      } catch (err) {
        // 401 handling in api() redirects to login; other errors are non-fatal here.
      }
    } else if (isAuthPage()) {
      try { await getMe(); } catch (err) { /* handled by api redirect */ }
    }
  }

  document.addEventListener('DOMContentLoaded', init);

  /* ---------------------------------------------------------------------- */
  /* Public namespace                                                       */
  /* ---------------------------------------------------------------------- */

  window.ChessMaster = {
    api,
    getMe,
    icon,
    hydrateIcons,
    escapeHtml,
    avatarHtml,
    displayNameOf,
    debounce,
    formatDateTime,
    formatDuration,
    reasonLabel,
    toast,
    Sound,
    sound: (kind) => Sound.play(kind),
    setButtonLoading,
    showFormMessage,
    clearFormMessage,
    openGameViewer,
    closeGameViewer,
    mountSidebar,
    renderSidebarUser,
    setActiveNav,
    closeSidebar,
    getPrefs: () => ({ ...prefs }),
    setPrefs,
    persistPrefs,
    TIME_CONTROLS,
    AVATARS: Object.keys(AVATAR_GLYPHS),
    AVATAR_GLYPHS,
    AVATAR_COLORS,
    INITIAL_FEN
  };
})();
