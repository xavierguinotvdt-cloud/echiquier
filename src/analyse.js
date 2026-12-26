// Écran « Analyser une partie »
import { Chess } from 'chess.js';
import { Board, arrow } from './board.js';
import { whiteScore } from './engine.js';
import { engines, toast, modal, nav } from './shared.js';
import { store } from './store.js';
import { h, sanFr, fmtScore, toCp, winPct, moveAccuracy, classify, LABEL, SYMBOL, pvToFr, fmtDateLong, uciToMove, splitPgn, findOpening, uid, cleanPgn } from './util.js';

const DEPTH_FULL = 14;

export function analyseView(root, params = {}) {
  let game = null;           // enregistrement de partie (ou partie libre)
  let line = [];             // coups SAN de la ligne affichée
  let variation = false;     // true si l'utilisateur explore une variante
  let idx = 0;               // position affichée = après idx demi-coups
  let fens = [];
  let engineOn = true;
  let destroyed = false;
  let running = false;

  const view = h('div', { class: 'view ana' });
  root.append(view);
  const left = h('div', { class: 'ana-left', style: { display: 'flex', gap: '10px', alignItems: 'flex-start' } });
  const evalbar = h('div', { class: 'evalbar', role: 'img', 'aria-label': 'Barre d\'évaluation' });
  const evalWhite = h('div', { class: 'white', style: { height: '50%' } });
  const evalTxt = h('div', { class: 'txt' });
  evalbar.append(evalWhite, evalTxt);
  const col = h('div', { class: 'board-col' });
  const head = h('div', { class: 'player', style: { height: '40px' } });
  const holder = h('div', { class: 'board-holder' });
  const navRow = h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' } });
  col.append(head, holder, navRow);
  evalbar.style.height = 'var(--board)'; evalbar.style.marginTop = '52px';
  left.append(evalbar, col);
  const side = h('aside', { class: 'side wide' });
  view.append(left, side);

  const board = new Board(holder, { onMove: (m) => explore(m), coordinates: store.settings.coords });

  const B = (label, aria, fn) => h('button', { class: 'btn icon', 'aria-label': aria, title: aria, onclick: fn }, label);
  navRow.append(
    B('⏮', 'Début de la partie', () => goto(0)), B('◀', 'Coup précédent', () => goto(idx - 1)),
    B('▶', 'Coup suivant', () => goto(idx + 1)), B('⏭', 'Fin de la partie', () => goto(line.length)),
    h('button', { class: 'btn', onclick: () => board.flip() }, 'Retourner l\'échiquier'));

  // Panneaux
  const secEngine = h('section', { class: 'panel', style: { padding: '16px 18px' } });
  const secGraph = h('section', { class: 'panel', style: { padding: '16px 18px' } });
  const secReview = h('section', { class: 'panel', style: { padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: '12px' } });
  const secMoves = h('section', { class: 'panel', style: { padding: '12px 6px', maxHeight: '260px', display: 'flex', flexDirection: 'column' } });
  const movesBox = h('div', { class: 'moves', style: { padding: '4px 10px' } });
  secMoves.append(movesBox);
  side.append(secEngine, secGraph, secReview, secMoves);

  const engHead = h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } });
  const engDepth = h('span', { class: 'psub' });
  const engToggle = h('label', { class: 'check', style: { fontSize: '13px' } }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { engineOn = e.target.checked; runEngine(); } }), 'Moteur');
  engHead.append(h('div', { class: 'label' }, 'Moteur · Stockfish 16'), h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center' } }, engDepth, engToggle));
  const linesBox = h('div', { class: 'lines' });
  secEngine.append(engHead, linesBox);

  // ---------- Chargement ----------
  function load(g) {
    game = g;
    line = g.moves.slice();
    variation = false;
    computeFens();
    renderHead();
    renderReview();
    idx = params.ply !== undefined ? Math.min(params.ply, line.length) : 0;
    goto(params.ply !== undefined ? idx : 0);
    if (params.full && !g.analysis) fullAnalysis();
  }
  function computeFens() {
    const c = new Chess(game.startFen || undefined);
    fens = [c.fen()];
    for (const san of line) { try { c.move(san); } catch { break; } fens.push(c.fen()); }
    line = line.slice(0, fens.length - 1);
  }
  function renderHead() {
    const g = game;
    head.replaceChildren(
      h('div', {}, h('span', { class: 'pname' }, g.white || 'Blancs'), h('span', { class: 'muted' }, '  vs  '), h('span', { class: 'pname' }, g.black || 'Noirs')),
      h('div', { class: 'psub', style: { textAlign: 'right' } }, [g.date ? fmtDateLong(g.date) : null, g.result && g.result !== '*' ? g.result : null, g.opening || null].filter(Boolean).join(' · ')));
  }

  // ---------- Navigation ----------
  function goto(i) {
    i = Math.max(0, Math.min(line.length, i));
    idx = i;
    const c = new Chess(fens[i]);
    let last = null;
    if (i > 0) { const p = new Chess(fens[i - 1]); try { const m = p.move(line[i - 1]); last = [m.from, m.to]; } catch {} }
    board.set(c, { color: 'both', lastMove: last });
    renderMoves();
    drawGraph();
    runEngine();
    showStoredEval();
  }

  function explore(m) {
    const c = new Chess(fens[idx]);
    let mv; try { mv = c.move(m); } catch { goto(idx); return; }
    if (!variation && idx < line.length && line[idx] === mv.san) { goto(idx + 1); return; }
    if (!variation) { variation = true; game._mainline = game.moves.slice(); }
    line = line.slice(0, idx).concat([mv.san]);
    computeFens();
    goto(idx + 1);
    renderReview();
  }
  function backToGame() {
    variation = false;
    line = game.moves.slice();
    computeFens();
    goto(Math.min(idx, line.length));
    renderReview();
  }

  function renderMoves() {
    const items = [];
    const c = new Chess(game.startFen || undefined);
    let num = c.moveNumber();
    if (c.turn() === 'b' && line.length) items.push(h('span', { class: 'num' }, `${num}.`), h('span', { class: 'mv' }, '…'));
    const A = !variation && game.analysis;
    line.forEach((san, i) => {
      const white = new Chess(fens[i]).turn() === 'w';
      if (white) items.push(h('span', { class: 'num' }, `${num}.`));
      const cls = A && A.cls ? A.cls[i] : null;
      items.push(h('button', { class: 'mv' + (i + 1 === idx ? ' cur' : ''), onclick: () => goto(i + 1) }, sanFr(san), cls ? h('span', { class: 'sym-' + cls }, SYMBOL[cls]) : null));
      if (!white) num++;
    });
    if (!line.length) items.push(h('span', { class: 'muted', style: { gridColumn: 'span 3', padding: '6px' } }, 'Aucun coup. Joue sur l\'échiquier pour explorer.'));
    movesBox.replaceChildren(...items);
    const cur = movesBox.querySelector('.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  // ---------- Moteur en direct ----------
  let engineGen = 0;
  async function runEngine() {
    if (running) { linesBox.replaceChildren(h('div', { class: 'muted' }, 'Analyse complète en cours…')); return; }
    engineGen++;
    const my = engineGen;
    engines.analysis.cancel();
    linesBox.replaceChildren();
    engDepth.textContent = '';
    const fen = fens[idx];
    const c = new Chess(fen);
    if (!engineOn) { linesBox.append(h('div', { class: 'muted' }, 'Moteur arrêté.')); board.shapes([]); return; }
    if (c.isGameOver()) { linesBox.append(h('div', { class: 'muted' }, c.isCheckmate() ? 'Échec et mat.' : 'Partie nulle.')); board.shapes([]); setEval(c.isCheckmate() ? { mate: 0, side: c.turn() } : { cp: 0 }); return; }
    if (running) { linesBox.append(h('div', { class: 'muted' }, 'Analyse complète en cours…')); return; }
    await new Promise((r) => setTimeout(r, 120));
    if (my !== engineGen || destroyed) return;
    await engines.analysis.search({
      fen, limit: { depth: 22 }, multipv: 3,
      onInfo: (lines) => {
        if (my !== engineGen || destroyed) return;
        engDepth.textContent = `profondeur ${lines[0].depth}`;
        linesBox.replaceChildren(...lines.map((l) => {
          const ws = whiteScore(l.score, fen);
          const neg = toCp(ws) < 0;
          return h('div', { class: 'line' }, h('span', { class: 'score' + (neg ? ' neg' : '') }, fmtScore(ws)), h('span', {}, pvToFr(fen, l.pv, 9)));
        }));
        const best = lines[0];
        setEval(whiteScore(best.score, fen));
        board.shapes(best.pv[0] ? [arrow(best.pv[0], 'green')] : []);
      }
    });
  }
  function setEval(ws) {
    let pct;
    if (ws.mate === 0) pct = ws.side === 'w' ? 0 : 100;
    else pct = winPct(toCp(ws));
    evalWhite.style.height = pct + '%';
    const txt = ws.mate === 0 ? '#' : fmtScore(ws);
    evalTxt.textContent = txt;
    evalTxt.style.bottom = pct >= 50 ? '4px' : 'auto';
    evalTxt.style.top = pct < 50 ? '4px' : 'auto';
    evalTxt.style.color = pct >= 50 ? '#15171c' : '#fff';
    evalbar.setAttribute('aria-label', `Évaluation : ${txt}`);
  }
  function showStoredEval() {
    const A = !variation && game.analysis;
    if (A && A.evals[idx] !== undefined && !engineOn) setEval({ cp: A.evals[idx] });
  }

  // ---------- Courbe ----------
  function drawGraph() {
    const A = !variation && game.analysis;
    secGraph.replaceChildren(h('div', { class: 'label' }, 'Courbe d\'évaluation'));
    if (!A) {
      secGraph.append(h('div', { class: 'muted', style: { marginTop: '10px', fontSize: '14px' } }, 'Lance l\'analyse complète pour afficher la courbe.'));
      return;
    }
    const W = 500, H = 110, n = A.evals.length - 1 || 1;
    const pts = A.evals.map((cp, i) => [i / n * W, H - winPct(cp) / 100 * H]);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Courbe d\'évaluation de la partie, cliquer pour aller au coup');
    svg.style.cssText = 'display:block;width:100%;height:110px;margin-top:10px;cursor:pointer';
    const area = `M0 ${H} ` + pts.map((p) => `L${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ') + ` L${W} ${H} Z`;
    svg.innerHTML = `<rect width="${W}" height="${H}" fill="#2a2d33"/><path d="${area}" fill="#e9e5dc" opacity=".9"/><line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#E0A43B" stroke-opacity=".5"/>`
      + A.cls.map((c, i) => c && c !== 'imprecision' ? `<circle cx="${pts[i + 1][0]}" cy="${pts[i + 1][1]}" r="4.5" fill="${c === 'gaffe' ? '#e06a62' : '#e8904a'}"/>` : '').join('')
      + `<line x1="${idx / n * W}" y1="0" x2="${idx / n * W}" y2="${H}" stroke="#E0A43B" stroke-width="2"/>`;
    svg.addEventListener('click', (e) => { const r = svg.getBoundingClientRect(); goto(Math.round((e.clientX - r.left) / r.width * n)); });
    secGraph.append(svg);
  }

  // ---------- Bilan ----------
  function renderReview() {
    secReview.replaceChildren(h('div', { class: 'label' }, 'Bilan de la partie'));
    if (variation) {
      secReview.append(h('div', { class: 'muted', style: { fontSize: '14px' } }, 'Tu explores une variante. La partie d\'origine n\'est pas modifiée.'),
        h('button', { class: 'btn', onclick: backToGame }, 'Revenir à la partie'));
      return;
    }
    const A = game.analysis;
    if (!A) {
      secReview.append(
        h('div', { class: 'muted', style: { fontSize: '14px', lineHeight: '1.5' } }, 'Stockfish passe en revue chaque coup : précision, imprécisions, erreurs et gaffes.'),
        h('button', { class: 'btn primary', onclick: fullAnalysis, disabled: running || !line.length }, running ? 'Analyse en cours…' : 'Lancer l\'analyse complète'));
      return;
    }
    const me = game.userColor || null;
    const sides = me ? [me] : ['w', 'b'];
    for (const s of sides) {
      const st = A.stats[s];
      if (!me) secReview.append(h('div', { class: 'psub' }, s === 'w' ? `Blancs · ${game.white}` : `Noirs · ${game.black}`));
      secReview.append(h('div', { class: 'stats4' },
        h('div', { class: 'stat' }, h('div', { class: 'n' }, `${st.acc} %`), h('div', { class: 'l' }, 'Précision')),
        h('div', { class: 'stat' }, h('div', { class: 'n', style: { color: 'var(--inacc)' } }, st.imprecision), h('div', { class: 'l' }, 'Imprécisions ?!')),
        h('div', { class: 'stat' }, h('div', { class: 'n', style: { color: 'var(--warn)' } }, st.erreur), h('div', { class: 'l' }, 'Erreurs ?')),
        h('div', { class: 'stat' }, h('div', { class: 'n', style: { color: 'var(--bad)' } }, st.gaffe), h('div', { class: 'l' }, 'Gaffes ??'))));
    }
    // pire coup du joueur
    const worst = A.worst && (me ? A.worst[me] : (A.worst.w && A.worst.b ? (A.worst.w.loss > A.worst.b.loss ? A.worst.w : A.worst.b) : A.worst.w || A.worst.b));
    if (worst) {
      const i = worst.ply;
      const [, turn, , , , full] = fens[i].split(' ');
      const numTxt = turn === 'w' ? `${full}.` : `${full}…`;
      secReview.append(h('button', { class: 'panel', style: { textAlign: 'left', padding: '12px 14px', background: '#2b1f1e', borderColor: '#4a2c29', color: '#e6d4d1', lineHeight: '1.45', fontSize: '14px' }, onclick: () => goto(i) },
        h('b', { style: { color: '#f08a80' } }, `Coup ${numTxt}${sanFr(game.moves[i])} ${SYMBOL[worst.cls] || ''}`), ` ${LABEL[worst.cls] || 'Le coup le plus coûteux'}. Le meilleur était ${pvToFr(fens[i], [A.best[i]], 1).replace(/^\d+\.(\.\.\.|…)?/, '')} (${fmtScore({ cp: A.evals[i] })} avant le coup).`));
    }
    const mistakes = collectMistakes();
    if (mistakes.length && (game.userColor || true)) {
      secReview.append(h('button', { class: 'btn primary', onclick: addToTraining }, `Rejouer mes erreurs en exercices (${mistakes.length})`));
    }
    secReview.append(h('button', { class: 'btn ghost small', onclick: fullAnalysis, disabled: running }, 'Refaire l\'analyse'));
  }

  function collectMistakes() {
    const A = game.analysis; if (!A) return [];
    const me = game.userColor;
    const out = [];
    A.cls.forEach((c, i) => {
      if (c !== 'erreur' && c !== 'gaffe') return;
      const mover = new Chess(fens[i]).turn();
      if (me && mover !== me) return;
      out.push({ id: `${game.id}-${i}`, fen: fens[i], best: A.best[i], played: game.moves[i], gameId: game.id, ply: i, cls: c, date: game.date, opp: mover === 'w' ? game.black : game.white });
    });
    return out;
  }
  async function addToTraining() {
    const list = collectMistakes();
    const have = new Set(store.training.mistakes.map((m) => m.id));
    let n = 0;
    for (const m of list) if (!have.has(m.id)) { store.training.mistakes.push(m); n++; }
    await store.saveTraining();
    toast(n ? `${n} position${n > 1 ? 's' : ''} ajoutée${n > 1 ? 's' : ''} à « Mes erreurs »` : 'Ces positions sont déjà dans « Mes erreurs »');
    if (list.length) nav.go('train', { mode: 'mistakes' });
  }

  async function fullAnalysis() {
    if (running || !line.length) return;
    running = true;
    engines.analysis.cancel();
    engineGen++;
    const g = game;
    const total = fens.length;
    const evals = [], best = [];
    const bar = h('div', {}); const prog = h('div', { class: 'progress' }, bar);
    const txt = h('div', { class: 'psub' }, 'Analyse en cours…');
    secReview.replaceChildren(h('div', { class: 'label' }, 'Bilan de la partie'), txt, prog);
    for (let i = 0; i < total; i++) {
      if (destroyed) { running = false; return; }
      const c = new Chess(fens[i]);
      if (c.isCheckmate()) { evals[i] = c.turn() === 'w' ? -10000 : 10000; best[i] = null; }
      else if (c.isGameOver()) { evals[i] = 0; best[i] = null; }
      else {
        const r = await engines.analysis.search({ fen: fens[i], limit: { depth: DEPTH_FULL } });
        if (!r || !r.lines.length) { running = false; renderReview(); return; }
        evals[i] = toCp(whiteScore(r.lines[0].score, fens[i]));
        best[i] = r.lines[0].pv[0];
      }
      bar.style.width = `${Math.round((i + 1) / total * 100)}%`;
      txt.textContent = `Analyse du coup ${i + 1} sur ${total}…`;
    }
    const cls = [], stats = { w: { acc: 0, n: 0, imprecision: 0, erreur: 0, gaffe: 0, sum: 0 }, b: { acc: 0, n: 0, imprecision: 0, erreur: 0, gaffe: 0, sum: 0 } };
    const worst = { w: null, b: null };
    for (let i = 0; i < total - 1; i++) {
      const mover = new Chess(fens[i]).turn();
      const sign = mover === 'w' ? 1 : -1;
      const wb = winPct(sign * evals[i]), wa = winPct(sign * evals[i + 1]);
      const c = classify(wb, wa);
      cls[i] = c;
      const s = stats[mover];
      s.sum += moveAccuracy(wb, wa); s.n++;
      if (c) s[c]++;
      const loss = wb - wa;
      if (c && (!worst[mover] || loss > worst[mover].loss)) worst[mover] = { ply: i, loss, cls: c };
    }
    for (const k of ['w', 'b']) { stats[k].acc = stats[k].n ? Math.round(stats[k].sum / stats[k].n) : 0; delete stats[k].sum; }
    g.analysis = { evals, best, cls, stats, worst, depth: DEPTH_FULL, at: Date.now() };
    const saved = store.game(g.id);
    if (saved) { saved.analysis = g.analysis; await store.saveGames(); }
    running = false;
    renderReview(); drawGraph(); renderMoves(); runEngine();
    toast('Analyse terminée');
  }

  // ---------- Partie libre (FEN / PGN collés) ----------
  async function pasteDialog() {
    const ta = h('textarea', { rows: 8, placeholder: 'Colle ici une partie au format PGN ou une position FEN', style: { width: '100%' } });
    const ok = await modal('Analyser une position ou une partie', ta, [{ label: 'Annuler', value: false, cls: 'ghost' }, { label: 'Analyser', value: true, cls: 'primary' }]);
    if (!ok) return;
    const t = ta.value.trim();
    if (!t) return;
    try {
      if (/^\s*([rnbqkpRNBQKP1-8]+\/){7}/.test(t)) {
        new Chess(t);
        params = {}; load({ id: 'libre-' + uid(), white: 'Blancs', black: 'Noirs', moves: [], startFen: t, result: '*' });
      } else {
        const c = new Chess(); c.loadPgn(cleanPgn(splitPgn(t)[0] || t));
        const hd = c.header();
        const moves = c.history();
        const op = findOpening(hd.FEN || null, moves);
        params = {}; load({ id: 'libre-' + uid(), white: hd.White || 'Blancs', black: hd.Black || 'Noirs', result: hd.Result || '*', moves, startFen: hd.FEN || null, opening: hd.Opening || (op && op.name) || '' });
      }
    } catch (e) { toast('Je n\'ai pas pu lire ce texte (PGN ou FEN invalide).'); }
  }

  // ---------- Clavier ----------
  const onKey = (e) => {
    if (e.target.matches('input,textarea,select')) return;
    if (e.key === 'ArrowLeft') { goto(idx - 1); e.preventDefault(); }
    if (e.key === 'ArrowRight') { goto(idx + 1); e.preventDefault(); }
    if (e.key === 'Home') goto(0);
    if (e.key === 'End') goto(line.length);
  };
  document.addEventListener('keydown', onKey);
  const onResize = () => board.cg.redrawAll();
  window.addEventListener('resize', onResize);

  // ---------- Démarrage ----------
  const toolbar = h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
    h('button', { class: 'btn small', onclick: () => nav.go('games') }, 'Choisir une partie'),
    h('button', { class: 'btn small', onclick: pasteDialog }, 'Coller PGN / FEN'),
    h('button', { class: 'btn small', onclick: () => nav.go('play', { fen: fens[idx] }) }, 'Jouer cette position'));
  side.prepend(toolbar);

  let g0 = params.gameId ? store.game(params.gameId) : store.games[0];
  if (!g0) g0 = { id: 'libre-' + uid(), white: 'Blancs', black: 'Noirs', moves: [], startFen: null, result: '*' };
  load(g0);

  return {
    destroy() {
      destroyed = true;
      engines.analysis.cancel();
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      board.destroy(); view.remove();
    }
  };
}
