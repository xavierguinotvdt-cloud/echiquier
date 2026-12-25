// Échiquier interactif : chessground + règles chess.js
import { Chessground } from 'chessground';
import { Chess } from 'chess.js';
import { h } from './util.js';

export function destsOf(chess) {
  const dests = new Map();
  for (const m of chess.moves({ verbose: true })) {
    if (!dests.has(m.from)) dests.set(m.from, []);
    dests.get(m.from).push(m.to);
  }
  return dests;
}

export class Board {
  /**
   * el : conteneur ; opts : { orientation, onMove(moveObj) , viewOnly, coordinates }
   */
  constructor(el, opts = {}) {
    this.el = el;
    this.opts = opts;
    this.wrap = h('div', { class: 'board-wrap' });
    el.append(this.wrap);
    this.cg = Chessground(this.wrap, {
      orientation: opts.orientation || 'white',
      coordinates: opts.coordinates !== false,
      viewOnly: !!opts.viewOnly,
      animation: { enabled: true, duration: 180 },
      highlight: { lastMove: true, check: true },
      movable: { free: false, showDests: true, events: { after: (o, d) => this._after(o, d) } },
      premovable: { enabled: false },
      draggable: { enabled: !opts.viewOnly, showGhost: true },
      drawable: { enabled: true, visible: true },
      fen: opts.fen || 'start'
    });
    this.chess = new Chess(opts.fen || undefined);
    this.canMove = () => true;
    window.__board = this;
  }
  // Affiche une position (chess.js) et autorise les coups pour `color` ('white'|'black'|'both'|null)
  set(chess, { color = null, lastMove = null, shapes = [] } = {}) {
    this.chess = chess;
    const turn = chess.turn() === 'w' ? 'white' : 'black';
    const movableColor = color === 'both' ? turn : color === turn ? turn : undefined;
    this.cg.set({
      fen: chess.fen(),
      turnColor: turn,
      lastMove: lastMove || undefined,
      check: chess.inCheck() ? turn : false,
      movable: { color: movableColor, dests: movableColor ? destsOf(chess) : new Map() }
    });
    this.cg.setAutoShapes(shapes);
  }
  shapes(list) { this.cg.setAutoShapes(list || []); }
  orientation(o) { this.cg.set({ orientation: o }); }
  flip() { this.cg.toggleOrientation(); }
  async _after(orig, dest) {
    const piece = this.chess.get(orig);
    let promotion;
    if (piece && piece.type === 'p' && (dest[1] === '8' || dest[1] === '1')) {
      promotion = await this._askPromotion(piece.color);
      if (!promotion) { this.set(this.chess, { color: 'both' }); return; }
    }
    if (this.opts.onMove) this.opts.onMove({ from: orig, to: dest, promotion });
  }
  _askPromotion(color) {
    return new Promise((res) => {
      const names = { q: 'Dame', r: 'Tour', b: 'Fou', n: 'Cavalier' };
      const glyph = color === 'w' ? { q: '♕', r: '♖', b: '♗', n: '♘' } : { q: '♛', r: '♜', b: '♝', n: '♞' };
      const box = h('div', { class: 'promo' },
        h('div', { class: 'promo-box', role: 'dialog', 'aria-label': 'Promotion' },
          h('div', { class: 'promo-title' }, 'Promotion du pion'),
          h('div', { class: 'promo-row' }, ...['q', 'r', 'b', 'n'].map((p) => h('button', { class: 'promo-btn', title: names[p], 'aria-label': names[p], onclick: () => { box.remove(); res(p); } }, glyph[p]))),
          h('button', { class: 'btn ghost small', onclick: () => { box.remove(); res(null); } }, 'Annuler')));
      this.wrap.append(box);
    });
  }
  destroy() { this.cg.destroy(); this.wrap.remove(); }
}

export function arrow(uci, brush = 'green') {
  return { orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush };
}
