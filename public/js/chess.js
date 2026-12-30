/*
 * ChessMaster board renderer.
 * A dependency-free, accessible 8x8 board used by the game page, puzzles,
 * settings preview and the game replay viewer. All move legality is decided
 * by the server (chess.js), never by this file.
 */
(function () {
  'use strict';

  const FILES = 'abcdefgh';
  const SOLID_GLYPHS = { k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F' };
  const OUTLINE_GLYPHS = { k: '\u2654', q: '\u2655', r: '\u2656', b: '\u2657', n: '\u2658', p: '\u2659' };

  function parseFen(fen) {
    const board = {};
    if (typeof fen !== 'string') return board;
    const rows = fen.split(' ')[0].split('/');
    for (let r = 0; r < 8 && r < rows.length; r++) {
      let file = 0;
      for (const ch of rows[r]) {
        if (ch >= '1' && ch <= '8') {
          file += Number(ch);
        } else if (SOLID_GLYPHS[ch.toLowerCase()]) {
          if (file < 8) board[FILES[file] + (8 - r)] = ch;
          file += 1;
        }
      }
    }
    return board;
  }

  function squareColor(square) {
    if (!/^[a-h][1-8]$/.test(square || '')) return null;
    const file = FILES.indexOf(square[0]);
    const rank = Number(square[1]);
    // a1 is a dark square. Even (file + rank) => light.
    return (file + rank) % 2 === 0 ? 'light' : 'dark';
  }

  class ChessBoardUI {
    constructor(element, options) {
      if (!element) throw new Error('ChessBoardUI requires a container element.');
      this.el = element;
      this.options = Object.assign({
        orientation: 'white',
        interactive: true,
        coordinates: true,
        onSquareClick: null,
        animate: true,
        animationDuration: 230
      }, options || {});
      this.orientation = this.options.orientation === 'black' ? 'black' : 'white';
      this.position = {};
      this.selected = null;
      this.targets = {};
      this.lastMove = null;
      this.checkSquare = null;
      this.squares = new Map();
      this.el.classList.add('chess-board');
      this.el.setAttribute('role', 'grid');
      this.el.addEventListener('click', (event) => {
        if (!this.options.interactive) return;
        const squareEl = event.target.closest('.sq');
        if (!squareEl || !this.el.contains(squareEl)) return;
        if (typeof this.options.onSquareClick === 'function') {
          this.options.onSquareClick(squareEl.dataset.square, event);
        }
      });
      this._build();
    }

    _build() {
      this.el.innerHTML = '';
      this.squares.clear();
      this.el.classList.toggle('board-static', !this.options.interactive);
      this.el.dataset.orientation = this.orientation;
      const fragment = document.createDocumentFragment();
      const blackOrientation = this.orientation === 'black';

      for (let displayRow = 0; displayRow < 8; displayRow++) {
        for (let displayCol = 0; displayCol < 8; displayCol++) {
          const fileIndex = blackOrientation ? 7 - displayCol : displayCol;
          const rank = blackOrientation ? displayRow + 1 : 8 - displayRow;
          const square = FILES[fileIndex] + rank;
          const light = (fileIndex + rank) % 2 === 0;

          const sq = document.createElement('button');
          sq.type = 'button';
          sq.className = `sq ${light ? 'sq-light' : 'sq-dark'}`;
          sq.dataset.square = square;
          sq.setAttribute('role', 'gridcell');
          sq.setAttribute('aria-label', square);
          sq.tabIndex = this.options.interactive ? 0 : -1;

          if (this.options.coordinates) {
            if (displayRow === 7) {
              const fileLabel = document.createElement('span');
              fileLabel.className = `coord coord-file ${light ? 'coord-on-light' : 'coord-on-dark'}`;
              fileLabel.textContent = FILES[fileIndex];
              sq.appendChild(fileLabel);
            }
            if (displayCol === 0) {
              const rankLabel = document.createElement('span');
              rankLabel.className = `coord coord-rank ${light ? 'coord-on-light' : 'coord-on-dark'}`;
              rankLabel.textContent = String(rank);
              sq.appendChild(rankLabel);
            }
          }

          this.squares.set(square, sq);
          fragment.appendChild(sq);
        }
      }
      this.el.appendChild(fragment);
    }

    setInteractive(interactive) {
      this.options.interactive = !!interactive;
      this.el.classList.toggle('board-static', !this.options.interactive);
      for (const sq of this.squares.values()) sq.tabIndex = this.options.interactive ? 0 : -1;
    }

    setOrientation(orientation, opts) {
      const next = orientation === 'black' ? 'black' : 'white';
      if (next === this.orientation) return;
      this.orientation = next;
      this._build();
      this._paintPieces(opts && opts.animateMove);
      this._paintHighlights();
    }

    flip() {
      this.setOrientation(this.orientation === 'white' ? 'black' : 'white');
    }

    setPosition(fen, opts) {
      this.position = parseFen(fen);
      this._paintPieces(opts && opts.animateMove);
      this._paintHighlights();
    }

    /** Restore an empty board (used before the first state arrives). */
    clear() {
      this.position = {};
      this.selected = null;
      this.targets = {};
      this.lastMove = null;
      this.checkSquare = null;
      this._paintPieces();
      this._paintHighlights();
    }

    setHighlights(state) {
      if ('selected' in state) this.selected = state.selected || null;
      if ('targets' in state) {
        this.targets = {};
        const list = state.targets || [];
        for (const target of list) {
          if (typeof target === 'string') {
            this.targets[target] = { to: target, capture: !!this.position[target], promotion: false };
          } else if (target && target.to) {
            this.targets[target.to] = {
              to: target.to,
              capture: target.capture !== undefined ? !!target.capture : !!this.position[target.to],
              promotion: !!target.promotion
            };
          }
        }
      }
      if ('lastMove' in state) {
        const lm = state.lastMove;
        this.lastMove = lm && lm.from && lm.to ? { from: lm.from, to: lm.to } : null;
      }
      if ('checkSquare' in state) this.checkSquare = state.checkSquare || null;
      this._paintHighlights();
    }

    clearHighlights() {
      this.setHighlights({ selected: null, targets: [], lastMove: null, checkSquare: null });
    }

    _paintPieces(animateMove) {
      for (const [square, sq] of this.squares) {
        const oldPiece = sq.querySelector('.piece');
        const code = this.position[square];
        if (!code) {
          if (oldPiece) oldPiece.remove();
          continue;
        }
        if (oldPiece && oldPiece.dataset.code === code) continue;
        if (oldPiece) oldPiece.remove();

        const isWhite = code === code.toUpperCase();
        const type = code.toLowerCase();
        const piece = document.createElement('span');
        piece.className = `piece ${isWhite ? 'white' : 'black'}`;
        piece.dataset.code = code;
        piece.dataset.piece = type;
        piece.setAttribute('aria-hidden', 'true');

        const solid = document.createElement('span');
        solid.className = 'glyph glyph-solid';
        solid.textContent = SOLID_GLYPHS[type];
        const outline = document.createElement('span');
        outline.className = 'glyph glyph-outline';
        outline.textContent = OUTLINE_GLYPHS[type];
        piece.appendChild(solid);
        piece.appendChild(outline);
        sq.appendChild(piece);
      }

      // Square labels for assistive tech.
      for (const [square, sq] of this.squares) {
        const code = this.position[square];
        if (!code) {
          sq.setAttribute('aria-label', square);
          continue;
        }
        const colorName = code === code.toUpperCase() ? 'White' : 'Black';
        const names = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
        sq.setAttribute('aria-label', `${colorName} ${names[code.toLowerCase()]} on ${square}`);
      }

      // Smooth slide animation for the piece that just moved.
      const shouldAnimate = animateMove && this.options.animate && animateMove.from && animateMove.to && animateMove.from !== animateMove.to;
      if (shouldAnimate && typeof Element.prototype.animate === 'function') {
        const fromEl = this.squares.get(animateMove.from);
        const toEl = this.squares.get(animateMove.to);
        const piece = toEl && toEl.querySelector('.piece');
        if (fromEl && toEl && piece) {
          const fromRect = fromEl.getBoundingClientRect();
          const toRect = toEl.getBoundingClientRect();
          const dx = fromRect.left - toRect.left;
          const dy = fromRect.top - toRect.top;
          if (dx || dy) {
            piece.animate(
              [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
              { duration: this.options.animationDuration || 230, easing: 'cubic-bezier(.2,.75,.25,1)' }
            );
          }
        }
      }
    }

    _paintHighlights() {
      const targetMap = this.targets || {};
      for (const [square, sq] of this.squares) {
        sq.classList.toggle('selected', this.selected === square);
        sq.classList.toggle('last-move', !!this.lastMove && (this.lastMove.from === square || this.lastMove.to === square));
        sq.classList.toggle('in-check', this.checkSquare === square);
        const target = targetMap[square];
        sq.classList.toggle('legal', !!target);
        sq.classList.toggle('legal-capture', !!target && !!target.capture);
        sq.classList.toggle('legal-promotion', !!target && !!target.promotion);
      }
    }
  }

  window.ChessBoardUI = ChessBoardUI;
  window.ChessPieces = {
    solid: SOLID_GLYPHS,
    outline: OUTLINE_GLYPHS,
    parseFen,
    squareColor
  };
})();
