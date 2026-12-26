// Enveloppe du moteur Stockfish (WebAssembly, dans un Worker)
const MOBILE = typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
export class Engine {
  constructor(name = 'moteur') {
    this.name = name;
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.gen = 0;
    this.running = false;
    this.opts = {};
    this.w = new Worker('engine/stockfish-nnue-16-single.js');
    this.w.onmessage = (e) => {
      const line = typeof e.data === 'string' ? e.data : '';
      for (const f of Array.from(this.listeners)) f(line);
    };
    this.w.onerror = (e) => console.error('Moteur', e);
    this.ready = this._init();
  }
  send(cmd) { this.w.postMessage(cmd); }
  wait(pred) {
    return new Promise((res) => {
      const f = (l) => { if (pred(l)) { this.listeners.delete(f); res(l); } };
      this.listeners.add(f);
    });
  }
  async _init() {
    this.send('uci');
    await this.wait((l) => l === 'uciok');
    this.send(`setoption name Hash value ${MOBILE ? 16 : 64}`);
    this.send('isready');
    await this.wait((l) => l === 'readyok');
  }
  async setOption(name, value) {
    if (this.opts[name] === value) return;
    this.opts[name] = value;
    this.send(`setoption name ${name} value ${value}`);
  }
  // Annule tout ce qui est en attente et arrête la recherche en cours
  cancel() {
    this.gen++;
    if (this.running) this.send('stop');
  }
  /**
   * Lance une recherche. fen : position ; limit : { depth } | { movetime } | { infinite: true }
   * onInfo(lines) est appelé à chaque info (lines[i] = { multipv, depth, score:{cp|mate} (côté au trait), pv:[uci] })
   * Renvoie { bestmove, lines } ou null si annulée avant de démarrer.
   */
  search({ fen, limit = { depth: 12 }, multipv = 1, options = {}, onInfo }) {
    const myGen = this.gen;
    const job = async () => {
      await this.ready;
      if (myGen !== this.gen) return null;
      for (const [k, v] of Object.entries(options)) await this.setOption(k, v);
      await this.setOption('MultiPV', multipv);
      this.send('isready');
      await this.wait((l) => l === 'readyok');
      if (myGen !== this.gen) return null;
      this.send(`position fen ${fen}`);
      const lines = [];
      const f = (l) => {
        if (!l.startsWith('info') || !l.includes(' pv ')) return;
        const p = parseInfo(l);
        if (!p) return;
        lines[p.multipv - 1] = p;
        if (onInfo) onInfo(lines.filter(Boolean).slice(), p);
      };
      this.listeners.add(f);
      const go = limit.infinite ? 'go infinite' : limit.movetime ? `go movetime ${Math.round(limit.movetime)}` : `go depth ${limit.depth}`;
      this.running = true;
      this.send(go);
      const bm = await this.wait((l) => l.startsWith('bestmove'));
      this.running = false;
      this.listeners.delete(f);
      const best = bm.split(' ')[1];
      return { bestmove: best && best !== '(none)' ? best : null, lines: lines.filter(Boolean), cancelled: myGen !== this.gen };
    };
    const p = this.queue.then(job, job);
    this.queue = p.catch(() => {});
    return p;
  }
}

function parseInfo(l) {
  const t = l.split(' ');
  const o = { multipv: 1, depth: 0, score: null, pv: [] };
  for (let i = 1; i < t.length; i++) {
    const k = t[i];
    if (k === 'depth') o.depth = +t[++i];
    else if (k === 'multipv') o.multipv = +t[++i];
    else if (k === 'score') {
      const kind = t[++i]; const v = +t[++i];
      o.score = kind === 'mate' ? { mate: v } : { cp: v };
      if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') { o.bound = true; i++; }
    } else if (k === 'nodes') o.nodes = +t[++i];
    else if (k === 'pv') { o.pv = t.slice(i + 1); break; }
  }
  if (!o.score || o.bound) return null;
  return o;
}

// Score du point de vue des blancs à partir d'un score « côté au trait »
export function whiteScore(score, fen) {
  if (!score) return null;
  const black = fen.split(' ')[1] === 'b';
  if (!black) return score;
  return score.mate !== undefined ? { mate: -score.mate } : { cp: -score.cp };
}

// Niveaux de jeu
export const LEVELS = [
  { n: 1, label: 'Débutant', opts: { UCI_LimitStrength: false, 'Skill Level': 0 }, depth: 1 },
  { n: 2, label: 'Novice', opts: { UCI_LimitStrength: false, 'Skill Level': 1 }, depth: 2 },
  { n: 3, label: 'Apprenti', opts: { UCI_LimitStrength: false, 'Skill Level': 3 }, depth: 3 },
  { n: 4, label: 'Joueur de club débutant', opts: { UCI_LimitStrength: false, 'Skill Level': 5 }, depth: 5 },
  { n: 5, label: '≈ 1 350 Elo', opts: { 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: 1350 } },
  { n: 6, label: '≈ 1 500 Elo', opts: { 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: 1500 } },
  { n: 7, label: '≈ 1 650 Elo', opts: { 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: 1650 } },
  { n: 8, label: '≈ 1 800 Elo', opts: { 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: 1800 } },
  { n: 9, label: '≈ 2 000 Elo', opts: { 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: 2000 } },
  { n: 10, label: '≈ 2 200 Elo', opts: { 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: 2200 } },
  { n: 11, label: '≈ 2 500 Elo', opts: { 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: 2500 } },
  { n: 12, label: 'Stockfish sans limite', opts: { 'Skill Level': 20, UCI_LimitStrength: false } }
];
