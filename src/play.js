// Écran « Jouer contre l'ordinateur »
import { Chess } from 'chess.js';
import { Board, arrow } from './board.js';
import { LEVELS, whiteScore } from './engine.js';
import { engines, toast, modal, confirmBox, nav, ICON } from './shared.js';
import { store } from './store.js';
import { h, sanFr, fmtClock, toCp, winPct, classify, LABEL, pvToFr, findOpening, uid, uciToMove } from './util.js';

const TCS = [
  { id: '3+2', label: '3 min + 2 s', base: 180, inc: 2 },
  { id: '5+3', label: '5 min + 3 s', base: 300, inc: 3 },
  { id: '10+5', label: '10 min + 5 s', base: 600, inc: 5 },
  { id: '15+10', label: '15 min + 10 s', base: 900, inc: 10 },
  { id: '30+0', label: '30 min', base: 1800, inc: 0 },
  { id: 'none', label: 'Sans pendule', base: 0, inc: 0 }
];
const tcOf = (id) => TCS.find((t) => t.id === id) || TCS[2];

const GOOD = ['Bon coup.', 'Bien joué.', 'Solide.', 'Coup juste.', 'Rien à redire.'];

export function playView(root, params = {}) {
  let g = null;            // partie en cours (objet sérialisable)
  let chess = null;
  let board = null;
  let tick = null, lastTick = 0;
  let thinking = false;
  let destroyed = false;
  const analysis = [];     // par demi-coup : { cp (blancs), best, fen }
  let hintShown = false;

  const el = {};
  const view = h('div', { class: 'view' });
  root.append(view);

  // ---------- Construction de l'écran ----------
  const col = h('div', { class: 'board-col' });
  el.top = h('div', { class: 'player' });
  el.boardHolder = h('div', { class: 'board-holder' });
  el.bottom = h('div', { class: 'player' });
  col.append(el.top, el.boardHolder, el.bottom);
  el.side = h('aside', { class: 'side' });
  view.append(col, el.side);

  board = new Board(el.boardHolder, { onMove: (m) => userMove(m), coordinates: store.settings.coords });

  function playerBar(isMe) {
    const color = isMe ? g.color : (g.color === 'w' ? 'b' : 'w');
    const lvl = LEVELS[g.level - 1];
    const name = isMe ? store.settings.name : `Stockfish · niveau ${g.level}`;
    const sub = isMe ? (color === 'w' ? 'Blancs' : 'Noirs') : `${lvl.label} · ${color === 'w' ? 'Blancs' : 'Noirs'}`;
    const initials = (store.settings.name || 'Moi').split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase();
    const clk = h('div', { class: 'clock', id: isMe ? 'clk-me' : 'clk-op' }, g.tc ? fmtClock(g.clocks[color]) : '—');
    return [h('div', { class: 'who' },
      h('div', { class: 'avatar' + (isMe ? ' me' : '') }, isMe ? initials : '♚'),
      h('div', {}, h('div', { class: 'pname' }, name), h('div', { class: 'psub' }, sub))), clk];
  }

  function renderPlayers() {
    el.top.replaceChildren(...playerBar(false));
    el.bottom.replaceChildren(...playerBar(true));
    updateClocks();
  }

  function updateClocks() {
    if (!g) return;
    const me = g.color, op = me === 'w' ? 'b' : 'w';
    const turn = chess.turn();
    for (const [id, c] of [['clk-me', me], ['clk-op', op]]) {
      const n = document.getElementById(id);
      if (!n) continue;
      n.textContent = g.tc ? fmtClock(g.clocks[c]) : '—';
      n.classList.toggle('active', !g.result && turn === c && g.started);
      n.classList.toggle('low', !!g.tc && g.clocks[c] < 20000 && !g.result);
    }
  }

  function renderSide() {
    const tc = g.tc ? tcOf(g.tcId).label : 'Sans pendule';
    const opening = g.opening ? `${g.eco} · ${g.opening}` : (g.startFen ? 'Position choisie' : 'Nouvelle partie');
    el.moves = h('div', { class: 'moves', role: 'list', 'aria-label': 'Feuille de partie' });
    el.coach = h('div', { class: 'coach', 'aria-live': 'polite' });
    const panel = h('section', { class: 'panel game-panel' },
      h('div', { class: 'game-head' },
        h('div', { class: 'label' }, g.result ? 'Partie terminée' : 'Partie en cours'),
        h('h2', { style: { marginTop: '4px', fontSize: '20px' } }, opening),
        h('div', { class: 'psub', style: { marginTop: '2px' } }, `${tc}${g.takebacks || g.hints ? ' · non classée' : ''}`)),
      el.moves);
    if (g.result) {
      panel.append(h('div', { class: 'result' },
        h('div', { class: 'big' }, resultText()),
        h('div', { class: 'psub', style: { marginTop: '4px' } }, g.termination)));
      panel.append(h('div', { class: 'actions' },
        h('button', { class: 'btn primary', onclick: () => nav.go('analyse', { gameId: g.id, full: true }) }, 'Analyser la partie'),
        h('button', { class: 'btn', onclick: () => newGameDialog() }, 'Nouvelle partie'),
        h('button', { class: 'btn', style: { gridColumn: 'span 2' }, onclick: () => startGame({ ...g.setup, color: g.color === 'w' ? 'b' : 'w' }) }, 'Revanche (couleurs inversées)')));
    } else {
      if (g.coach) panel.append(el.coach);
      el.btnHint = h('button', { class: 'btn', onclick: hint }, 'Indice');
      el.btnUndo = h('button', { class: 'btn', onclick: takeback }, 'Annuler le coup');
      panel.append(h('div', { class: 'actions' }, el.btnHint, el.btnUndo,
        h('button', { class: 'btn', onclick: offerDraw }, 'Proposer nulle'),
        h('button', { class: 'btn danger', onclick: resign }, 'Abandonner')));
    }
    el.side.replaceChildren(panel);
    renderMoves();
    if (g.coach && !g.result) setCoach(g.coachMsg || (g.moves.length ? '' : 'Bonne partie ! Je commente tes coups au fil du jeu. Demande un <b>indice</b> si tu bloques.'));
  }

  function resultText() {
    if (g.result === '1/2-1/2') return 'Nulle ½-½';
    const iWin = (g.result === '1-0' && g.color === 'w') || (g.result === '0-1' && g.color === 'b');
    return iWin ? `Victoire ${g.result}` : `Défaite ${g.result}`;
  }

  function renderMoves() {
    if (!el.moves) return;
    const hist = chess.history({ verbose: true });
    const items = [];
    let num = g.startFen ? parseInt(g.startFen.split(' ')[5], 10) : 1;
    let i = 0;
    if (hist.length && hist[0].color === 'b') {
      items.push(h('span', { class: 'num' }, `${num}.`), h('span', { class: 'mv' }, '…'));
    }
    for (const m of hist) {
      if (m.color === 'w') items.push(h('span', { class: 'num' }, `${num}.`));
      const cls = analysis[i + 1] && analysis[i + 1].cls;
      const span = h('span', { class: 'mv' + (i === hist.length - 1 ? ' cur' : ''), role: 'listitem' }, sanFr(m.san),
        cls ? h('span', { class: 'sym-' + cls }, { gaffe: '??', erreur: '?', imprecision: '?!' }[cls]) : null);
      items.push(span);
      if (m.color === 'b') num++;
      i++;
    }
    el.moves.replaceChildren(...items);
    el.moves.scrollTop = el.moves.scrollHeight;
  }

  function setCoach(html) {
    if (!el.coach) return;
    g.coachMsg = html;
    el.coach.innerHTML = ICON.bulb + `<div>${html ? '<b>Coach :</b> ' + html : '<span class="muted">Le coach observe…</span>'}</div>`;
  }

  function sync(shapes = []) {
    const hist = chess.history({ verbose: true });
    const last = hist[hist.length - 1];
    const mine = !g.result && !thinking && chess.turn() === g.color;
    board.set(chess, { color: mine ? g.color === 'w' ? 'white' : 'black' : null, lastMove: last ? [last.from, last.to] : null, shapes });
    renderMoves();
    updateClocks();
    if (el.btnUndo) el.btnUndo.disabled = g.moves.length < 1 || !!g.result;
  }

  // ---------- Déroulement ----------
  function save() { store.current = g.result ? null : g; store.saveCurrent(); }

  async function startGame(setup) {
    engines.play.cancel(); engines.analysis.cancel();
    const color = setup.color === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : setup.color;
    const tc = tcOf(setup.tc);
    g = {
      id: uid(), date: Date.now(), setup: { ...setup }, color, level: setup.level, coach: setup.coach,
      tcId: tc.id, tc: tc.base ? { base: tc.base * 1000, inc: tc.inc * 1000 } : null,
      clocks: { w: tc.base * 1000, b: tc.base * 1000 }, startFen: setup.fen || null,
      moves: [], result: null, termination: '', takebacks: 0, hints: 0, started: false, eco: '', opening: ''
    };
    analysis.length = 0;
    chess = new Chess(g.startFen || undefined);
    board.orientation(color === 'w' ? 'white' : 'black');
    renderPlayers(); renderSide(); sync();
    save();
    analyseCurrent();
    if (chess.turn() !== g.color) engineMove();
    startTicking();
  }

  function resume(saved) {
    g = saved;
    chess = new Chess(g.startFen || undefined);
    for (const san of g.moves) { try { chess.move(san); } catch { break; } }
    board.orientation(g.color === 'w' ? 'white' : 'black');
    renderPlayers(); renderSide(); sync();
    analyseCurrent();
    if (!g.result && chess.turn() !== g.color) engineMove();
    startTicking();
  }

  function startTicking() {
    clearInterval(tick);
    lastTick = performance.now();
    tick = setInterval(() => {
      const now = performance.now(); const dt = now - lastTick; lastTick = now;
      if (!g || g.result || !g.tc || !g.started) return;
      const c = chess.turn();
      g.clocks[c] -= dt;
      if (g.clocks[c] <= 0) {
        g.clocks[c] = 0;
        finish(c === 'w' ? '0-1' : '1-0', c === g.color ? 'Temps écoulé' : 'Temps écoulé pour Stockfish');
      }
      updateClocks();
    }, 100);
  }

  function applyMove(m) {
    let mv;
    try { mv = chess.move(m); } catch { return null; }
    g.moves.push(mv.san);
    if (g.tc && g.started) g.clocks[mv.color] += g.tc.inc;
    if (!g.started && g.moves.length >= 1) g.started = true;
    const op = findOpening(g.startFen, g.moves);
    if (op && op.name !== g.opening) { g.opening = op.name; g.eco = op.eco; const t = el.side.querySelector('h2'); if (t) t.textContent = `${g.eco} · ${g.opening}`; }
    hintShown = false;
    return mv;
  }

  function userMove(m) {
    if (!g || g.result || thinking || chess.turn() !== g.color) return;
    const mv = applyMove(m);
    if (!mv) { sync(); return; }
    sync();
    save();
    analyseCurrent();
    if (checkEnd()) return;
    engineMove();
  }

  async function engineMove() {
    if (!g || g.result) return;
    thinking = true; sync();
    const lvl = LEVELS[g.level - 1];
    const myGame = g.id; const plyAt = g.moves.length;
    const remain = g.tc ? g.clocks[chess.turn()] : 60000;
    let movetime = Math.max(250, Math.min(2500, remain / 35 + (g.tc ? g.tc.inc * 0.6 : 0)));
    if (g.level <= 4) movetime = 400;
    const t0 = performance.now();
    const limit = lvl.depth ? { depth: lvl.depth } : { movetime };
    const r = await engines.play.search({ fen: chess.fen(), limit, options: lvl.opts });
    const elapsed = performance.now() - t0;
    if (destroyed || !g || g.id !== myGame || g.moves.length !== plyAt || g.result || !r || r.cancelled) { thinking = false; return; }
    if (elapsed < 450) await new Promise((res) => setTimeout(res, 450 - elapsed));
    if (destroyed || g.id !== myGame || g.moves.length !== plyAt) { thinking = false; return; }
    thinking = false;
    if (!r.bestmove) { checkEnd(); return; }
    applyMove(uciToMove(r.bestmove));
    sync();
    save();
    analyseCurrent();
    checkEnd();
  }

  // Analyse de fond pour le coach (profondeur modérée)
  async function analyseCurrent() {
    if (!g) return;
    const ply = g.moves.length; const fen = chess.fen(); const myGame = g.id;
    if (chess.isGameOver()) return;
    const r = await engines.analysis.search({ fen, limit: { depth: 13 } });
    if (!r || r.cancelled || !g || g.id !== myGame || !r.lines.length) return;
    const best = r.lines[0];
    analysis[ply] = { cp: toCp(whiteScore(best.score, fen)), best: best.pv[0], pv: best.pv, fen };
    if (g.moves.length === ply) {
      // le coup précédent était-il le mien ?
      const prevPly = ply - 1;
      if (prevPly >= 0 && analysis[prevPly] && whoPlayed(prevPly) === g.color) commentOn(prevPly);
      if (hintShown && analysis[ply]) board.shapes([arrow(analysis[ply].best)]);
    }
  }

  function whoPlayed(ply) { // couleur qui a joué le demi-coup n° ply (0 = premier coup)
    const startTurn = g.startFen ? g.startFen.split(' ')[1] : 'w';
    return (ply % 2 === 0) ? startTurn : (startTurn === 'w' ? 'b' : 'w');
  }

  function commentOn(ply) {
    const before = analysis[ply], after = analysis[ply + 1];
    if (!before || !after) return;
    const sign = g.color === 'w' ? 1 : -1;
    const wb = winPct(sign * before.cp), wa = winPct(sign * after.cp);
    const cls = classify(wb, wa);
    after.cls = cls;
    renderMoves();
    if (!g.coach) return;
    const played = g.moves[ply];
    const bestFr = pvToFr(before.fen, [before.best], 1).replace(/^\d+\.(\.\.\.|…)?/, '');
    const playedUci = (() => { const c = new Chess(before.fen); try { const m = c.move(played); return m.from + m.to + (m.promotion || ''); } catch { return ''; } })();
    if (cls) {
      const msg = { gaffe: 'Aïe, c\'est une <b>gaffe</b>.', erreur: 'C\'est une <b>erreur</b>.', imprecision: 'Petite <b>imprécision</b>.' }[cls];
      setCoach(`${msg} ${bestFr} était plus fort.`);
    } else if (playedUci === before.best) {
      setCoach(`Excellent, ${sanFr(played)} est le meilleur coup !`);
    } else if (g.moves.length <= 16 && g.opening) {
      setCoach(`${GOOD[ply % GOOD.length]} On est dans : ${g.opening}.`);
    } else {
      setCoach(GOOD[ply % GOOD.length]);
    }
  }

  function checkEnd() {
    if (!chess.isGameOver()) return false;
    if (chess.isCheckmate()) finish(chess.turn() === 'w' ? '0-1' : '1-0', 'Échec et mat');
    else if (chess.isStalemate()) finish('1/2-1/2', 'Pat');
    else if (chess.isInsufficientMaterial()) finish('1/2-1/2', 'Matériel insuffisant');
    else if (chess.isThreefoldRepetition()) finish('1/2-1/2', 'Nulle par répétition');
    else finish('1/2-1/2', 'Règle des 50 coups');
    return true;
  }

  function finish(result, termination) {
    if (!g || g.result) return;
    engines.play.cancel();
    thinking = false;
    g.result = result; g.termination = termination;
    const me = store.settings.name || 'Moi';
    const bot = `Stockfish niv. ${g.level}`;
    const rec = {
      id: g.id, date: g.date, white: g.color === 'w' ? me : bot, black: g.color === 'b' ? me : bot,
      result, termination, moves: g.moves.slice(), startFen: g.startFen, eco: g.eco, opening: g.opening,
      timeControl: g.tc ? `${g.tc.base / 1000}+${g.tc.inc / 1000}` : '-', tcLabel: g.tc ? tcOf(g.tcId).label : 'Sans pendule',
      level: g.level, userColor: g.color, source: 'jeu', takebacks: g.takebacks, hints: g.hints
    };
    store.games.unshift(rec);
    store.saveGames();
    save();
    renderSide(); sync(); updateClocks();
    toast(`${resultText()} — ${termination}`);
  }

  // ---------- Actions ----------
  async function hint() {
    if (!g || g.result || chess.turn() !== g.color) { toast('Attends ton tour pour demander un indice.'); return; }
    g.hints++;
    hintShown = true;
    const a = analysis[g.moves.length];
    if (a) {
      board.shapes([arrow(a.best)]);
      if (g.coach) setCoach(`Regarde la flèche : ${pvToFr(a.fen, [a.best], 1).replace(/^\d+\.(\.\.\.|…)?/, '')} est le coup recommandé.`);
    } else toast('Le coach réfléchit… l\'indice arrive.');
    renderSide(); sync(a ? [arrow(a.best)] : []);
  }

  async function takeback() {
    if (!g || g.result || g.moves.length === 0) return;
    engines.play.cancel();
    thinking = false;
    // on revient au dernier moment où c'est à moi de jouer, avant mon dernier coup
    const undoOne = () => { chess.undo(); g.moves.pop(); analysis.length = Math.min(analysis.length, g.moves.length + 1); };
    const myLastIndex = (() => { for (let i = g.moves.length - 1; i >= 0; i--) if (whoPlayed(i) === g.color) return i; return -1; })();
    if (myLastIndex < 0) { toast('Aucun de tes coups à annuler.'); return; }
    while (g.moves.length > myLastIndex) undoOne();
    g.takebacks++;
    renderSide(); sync(); save();
    analyseCurrent();
    if (chess.turn() !== g.color) engineMove();
  }

  async function offerDraw() {
    if (!g || g.result) return;
    const a = analysis[g.moves.length];
    if (g.moves.length < 30) { toast('Stockfish refuse : il est encore tôt dans la partie.'); return; }
    const opSign = g.color === 'w' ? -1 : 1; // point de vue de l'ordinateur
    if (a && opSign * a.cp <= 25) finish('1/2-1/2', 'Nulle par accord mutuel');
    else toast('Stockfish refuse la nulle.');
  }

  async function resign() {
    if (!g || g.result) return;
    const ok = await confirmBox('Abandonner la partie ?', 'La partie sera enregistrée comme perdue dans « Mes parties ».', 'Abandonner', true);
    if (ok) finish(g.color === 'w' ? '0-1' : '1-0', 'Abandon');
  }

  // ---------- Nouvelle partie ----------
  async function newGameDialog(prefill = {}) {
    const s = { color: store.settings.color, level: store.settings.level, tc: store.settings.tc, coach: store.settings.coach, ...prefill };
    const segColor = h('div', { class: 'seg' });
    const colors = [['w', 'Blancs'], ['b', 'Noirs'], ['r', 'Au hasard']];
    const drawColor = () => segColor.replaceChildren(...colors.map(([v, l]) => h('button', { class: s.color === v ? 'on' : '', onclick: () => { s.color = v; drawColor(); } }, l)));
    drawColor();
    const lvlLabel = h('span', { style: { color: '#fff', fontWeight: '600' } });
    const showLvl = () => { lvlLabel.textContent = `Niveau ${s.level} · ${LEVELS[s.level - 1].label}`; };
    showLvl();
    const range = h('input', { type: 'range', min: 1, max: 12, value: s.level, 'aria-label': 'Niveau de Stockfish', oninput: (e) => { s.level = +e.target.value; showLvl(); } });
    const sel = h('select', { 'aria-label': 'Cadence', onchange: (e) => { s.tc = e.target.value; } }, ...TCS.map((t) => h('option', { value: t.id, selected: t.id === s.tc }, t.label)));
    const coach = h('input', { type: 'checkbox', checked: s.coach, onchange: (e) => { s.coach = e.target.checked; } });
    const body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '18px' } },
      prefill.fen ? h('div', { class: 'chip' }, 'Départ depuis une position choisie') : null,
      h('div', { class: 'field' }, h('div', { class: 'label' }, 'Je joue avec'), segColor),
      h('div', { class: 'field' }, h('div', { class: 'label' }, 'Force de l\'ordinateur'), lvlLabel, range),
      h('div', { class: 'field' }, h('div', { class: 'label' }, 'Cadence'), sel),
      h('label', { class: 'check' }, coach, 'Activer le coach (commentaires et indices)'));
    const ok = await modal('Nouvelle partie', body, [{ label: 'Annuler', value: false, cls: 'ghost' }, { label: 'Commencer', value: true, cls: 'primary' }]);
    if (!ok) { if (!g) renderEmpty(); return; }
    Object.assign(store.settings, { color: s.color, level: s.level, tc: s.tc, coach: s.coach });
    store.saveSettings();
    if (g && !g.result && g.moves.length > 0) {
      // la partie en cours est abandonnée
      finish(g.color === 'w' ? '0-1' : '1-0', 'Abandon (nouvelle partie)');
    }
    startGame({ ...s, fen: prefill.fen || null });
  }

  function renderEmpty() {
    chess = new Chess();
    board.set(chess, {});
    el.top.replaceChildren(); el.bottom.replaceChildren();
    el.side.replaceChildren(h('section', { class: 'panel', style: { padding: '24px', display: 'flex', flexDirection: 'column', gap: '14px' } },
      h('h2', {}, 'Prêt à jouer ?'),
      h('div', { class: 'muted', style: { lineHeight: '1.5' } }, 'Choisis ta couleur, la force de Stockfish et la cadence.'),
      h('button', { class: 'btn primary', onclick: () => newGameDialog() }, 'Nouvelle partie')));
  }

  // ---------- Démarrage ----------
  if (params.fen) newGameDialog({ fen: params.fen });
  else if (store.current && !store.current.result) resume(store.current);
  else { renderEmpty(); newGameDialog(); }

  const onResize = () => board.cg.redrawAll();
  window.addEventListener('resize', onResize);

  return {
    newGame: () => newGameDialog(),
    destroy() {
      destroyed = true;
      clearInterval(tick);
      window.removeEventListener('resize', onResize);
      engines.play.cancel(); engines.analysis.cancel();
      if (g && !g.result) save();
      board.destroy();
      view.remove();
    }
  };
}
