// Écran « Entraînement » : problèmes, finales, mes erreurs
import { Chess } from 'chess.js';
import { Board, arrow } from './board.js';
import { LEVELS, whiteScore } from './engine.js';
import { engines, toast, nav } from './shared.js';
import { store } from './store.js';
import { h, sanFr, pvToFr, uciToMove, toCp, winPct, fmtDate, material } from './util.js';

let PUZZLES = null, ENDGAMES = null;
async function loadData() {
  if (!PUZZLES) PUZZLES = await (await fetch('data/puzzles.json')).json();
  if (!ENDGAMES) ENDGAMES = await (await fetch('data/endgames.json')).json();
}

const todayKey = () => new Date().toISOString().slice(0, 10);

export function trainView(root, params = {}) {
  let mode = params.mode || 'puzzles';
  let destroyed = false;
  const T = store.training;
  const view = h('div', { class: 'view train' });
  root.append(view);
  const modes = h('section', { class: 'modes' });
  const center = h('div', { class: 'board-col' });
  const banner = h('div', { class: 'banner w' });
  const holder = h('div', { class: 'board-holder' });
  const under = h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', minHeight: '44px' } });
  center.append(banner, holder, under);
  const side = h('aside', { class: 'side', style: { width: '320px' } });
  view.append(modes, center, side);
  let onUserMove = () => {};
  const board = new Board(holder, { onMove: (m) => onUserMove(m), coordinates: store.settings.coords });

  function renderModes() {
    const M = (id, t, d, disabled) => h('button', { class: 'mode' + (mode === id ? ' on' : ''), disabled, onclick: () => { mode = id; start(); } }, h('div', { class: 't' }, t), h('div', { class: 'd' }, d));
    modes.replaceChildren(h('div', { class: 'label', style: { padding: '4px 2px' } }, 'Modes'),
      M('puzzles', 'Problèmes tactiques', `${PUZZLES.length} positions vérifiées`),
      M('endgames', 'Finales', `${ENDGAMES.length} finales essentielles`),
      M('mistakes', 'Mes erreurs', T.mistakes.length ? `${T.mistakes.length} position${T.mistakes.length > 1 ? 's' : ''} tirée${T.mistakes.length > 1 ? 's' : ''} de mes parties` : 'Analyse une partie pour en ajouter'),
      M('openings', 'Mes ouvertures', 'Prochaine version', true));
  }
  function setBanner(kind, text) {
    banner.className = 'banner ' + kind;
    banner.replaceChildren(...[kind === 'w' || kind === 'b' ? h('span', { class: 'dot ' + kind }) : null, text].filter((x) => x !== null));
  }
  function statsPanel() {
    const today = (T.history || []).filter((x) => x.day === todayKey()).reduce((s, x) => s + x.delta, 0);
    return h('section', { class: 'panel', style: { padding: '18px', display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: '8px', textAlign: 'center' } },
      h('div', {}, h('div', { class: 'bignum' }, Math.round(T.rating).toLocaleString('fr-FR')), h('div', { class: 'psub', style: { fontSize: '12px' } }, 'Niveau problèmes')),
      h('div', {}, h('div', { class: 'bignum', style: { color: today >= 0 ? 'var(--good)' : 'var(--bad)' } }, (today >= 0 ? '+' : '−') + Math.abs(Math.round(today))), h('div', { class: 'psub', style: { fontSize: '12px' } }, 'Aujourd\'hui')),
      h('div', {}, h('div', { class: 'bignum', style: { color: 'var(--accent)' } }, T.streak || 0), h('div', { class: 'psub', style: { fontSize: '12px' } }, 'Réussis d\'affilée')));
  }
  function weakPanel() {
    const rows = Object.entries(T.themes || {}).filter(([, v]) => v.tried >= 3).map(([k, v]) => [k, Math.round(v.ok / v.tried * 100), v.tried]).sort((a, b) => a[1] - b[1]).slice(0, 4);
    const sec = h('section', { class: 'panel', style: { padding: '18px', display: 'flex', flexDirection: 'column', gap: '10px' } }, h('div', { class: 'label' }, 'Mes points faibles'));
    if (!rows.length) sec.append(h('div', { class: 'muted', style: { fontSize: '14px' } }, 'Fais quelques problèmes : tes thèmes les plus difficiles apparaîtront ici.'));
    for (const [k, pct] of rows) sec.append(h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '14px' } }, h('span', {}, k), h('span', { style: { color: pct < 50 ? 'var(--bad)' : pct < 70 ? 'var(--warn)' : 'var(--good)' } }, `${pct} % réussis`)));
    if (rows.length) sec.append(h('button', { class: 'btn primary', style: { marginTop: '4px' }, onclick: () => { themeFilter = rows[0][0]; nextPuzzle(); } }, `Série spéciale : ${rows[0][0].toLowerCase()}`));
    return sec;
  }

  // ================= Problèmes =================
  let P = null, step = 0, c = null, failed = false, finished = false, hintLvl = 0, themeFilter = null;
  function pickPuzzle() {
    let pool = PUZZLES.filter((p) => T.done[p.id] === undefined);
    if (themeFilter) { const f = pool.filter((p) => p.themes.includes(themeFilter)); if (f.length) pool = f; else themeFilter = null; }
    if (!pool.length) pool = PUZZLES.slice();
    pool.sort((a, b) => Math.abs(a.rating - T.rating) - Math.abs(b.rating - T.rating));
    const near = pool.slice(0, 12);
    return near[Math.floor(Math.random() * near.length)];
  }
  function nextPuzzle() {
    P = pickPuzzle(); step = 0; failed = false; finished = false; hintLvl = 0;
    c = new Chess(P.fen);
    board.orientation(c.turn() === 'w' ? 'white' : 'black');
    setBanner(c.turn(), P.mate ? `${c.turn() === 'w' ? 'Les blancs' : 'Les noirs'} jouent et matent en ${P.mate} coup${P.mate > 1 ? 's' : ''}` : `${c.turn() === 'w' ? 'Les blancs' : 'Les noirs'} jouent et gagnent`);
    board.set(c, { color: c.turn() === 'w' ? 'white' : 'black' });
    onUserMove = puzzleMove;
    renderPuzzleSide();
    under.replaceChildren();
  }
  function renderPuzzleSide(msg) {
    const doneN = Object.keys(T.done).length;
    const sec = h('section', { class: 'panel', style: { padding: '18px', display: 'flex', flexDirection: 'column', gap: '12px' } },
      h('div', { class: 'label' }, `Problème · ${doneN} fait${doneN > 1 ? 's' : ''} sur ${PUZZLES.length}`),
      h('div', { class: 'progress' }, h('div', { style: { width: `${doneN / PUZZLES.length * 100}%` } })),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } }, ...(finished || failed ? P.themes : []).map((t) => h('span', { class: 'chip' }, t)), h('span', { class: 'chip' }, `Niveau ≈ ${P.rating}`)),
      msg ? h('div', { style: { padding: '12px 14px', borderRadius: '10px', background: 'var(--panel2)', fontSize: '14px', lineHeight: '1.5', color: '#d3d0c9' }, html: msg }) : null,
      finished
        ? h('button', { class: 'btn primary', onclick: nextPuzzle }, 'Problème suivant')
        : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: '10px' } },
          h('button', { class: 'btn', onclick: puzzleHint }, hintLvl === 0 ? 'Indice' : 'Indice suivant'),
          h('button', { class: 'btn', onclick: showSolution }, 'Voir la solution')),
      themeFilter ? h('button', { class: 'btn ghost small', onclick: () => { themeFilter = null; toast('Série spéciale terminée'); nextPuzzle(); } }, `Quitter la série « ${themeFilter} »`) : null);
    side.replaceChildren(statsPanel(), sec, weakPanel());
  }
  function record(ok) {
    if (T.done[P.id] !== undefined) return;
    const n = Object.keys(T.done).length;
    const K = n < 20 ? 40 : 24;
    const exp = 1 / (1 + Math.pow(10, (P.rating - T.rating) / 400));
    const delta = K * ((ok ? 1 : 0) - exp);
    T.rating = Math.max(400, T.rating + delta);
    T.done[P.id] = ok ? 1 : 0;
    T.streak = ok ? (T.streak || 0) + 1 : 0;
    T.history = (T.history || []).concat([{ day: todayKey(), delta, id: P.id }]).slice(-2000);
    for (const t of P.themes) { const s = T.themes[t] || { tried: 0, ok: 0 }; s.tried++; if (ok) s.ok++; T.themes[t] = s; }
    store.saveTraining();
  }
  function puzzleMove(m) {
    if (finished) return;
    let mv; try { mv = c.move(m); } catch { board.set(c, { color: turnColor() }); return; }
    const uci = mv.from + mv.to + (mv.promotion || '');
    const expected = P.moves[step];
    const last = step === P.moves.length - 1;
    if (uci === expected || (last && c.isCheckmate())) {
      step++;
      board.set(c, { lastMove: [mv.from, mv.to] });
      if (step >= P.moves.length) return success();
      setTimeout(() => {
        if (destroyed) return;
        const r = c.move(uciToMove(P.moves[step])); step++;
        board.set(c, { color: turnColor(), lastMove: [r.from, r.to] });
        renderPuzzleSide('Bien vu ! Continue.');
      }, 380);
    } else {
      c.undo();
      if (!failed) { failed = true; record(false); }
      setBanner('ko', 'Ce n\'est pas le bon coup. Réessaie !');
      board.set(c, { color: turnColor() });
      renderPuzzleSide(`${sanFr(mv.san)} ne fonctionne pas ici.`);
    }
  }
  function turnColor() { return c.turn() === 'w' ? 'white' : 'black'; }
  function success() {
    finished = true;
    if (!failed) record(true);
    setBanner('ok', failed ? 'Résolu (après une erreur)' : 'Bravo, problème résolu !');
    renderPuzzleSide(solutionText());
  }
  function solutionText() { return `<b>Solution :</b> ${pvToFr(P.fen, P.moves, 12)}`; }
  function puzzleHint() {
    if (finished) return;
    hintLvl++;
    const exp = P.moves[step];
    if (!failed && hintLvl === 1) { /* un indice compte comme une aide, pas comme un échec */ }
    if (hintLvl === 1) {
      const piece = c.get(exp.slice(0, 2));
      const names = { p: 'un pion', n: 'un cavalier', b: 'un fou', r: 'une tour', q: 'la dame', k: 'le roi' };
      board.shapes([{ orig: exp.slice(0, 2), brush: 'yellow' }]);
      renderPuzzleSide(`<b>Indice :</b> c'est ${names[piece.type]} qui joue. ${P.themes[0] ? 'Thème : ' + P.themes[0].toLowerCase() + '.' : ''}`);
    } else {
      board.shapes([arrow(exp, 'yellow')]);
      renderPuzzleSide('<b>Indice :</b> la flèche montre le coup à jouer.');
    }
  }
  function showSolution() {
    if (finished) return;
    if (!failed) { failed = true; record(false); }
    finished = true;
    const play = () => {
      if (destroyed || step >= P.moves.length) { setBanner('ko', 'Solution affichée'); renderPuzzleSide(solutionText()); return; }
      const r = c.move(uciToMove(P.moves[step])); step++;
      board.set(c, { lastMove: [r.from, r.to] });
      setTimeout(play, 650);
    };
    play();
  }

  // ================= Mes erreurs =================
  let M = null;
  function nextMistake() {
    const list = T.mistakes;
    if (!list.length) {
      c = new Chess(); board.set(c, {}); setBanner('w', 'Aucune position pour l\'instant');
      side.replaceChildren(h('section', { class: 'panel', style: { padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', lineHeight: '1.5' } },
        h('h2', {}, 'Mes erreurs'), h('div', { class: 'muted' }, 'Analyse une de tes parties puis clique sur « Rejouer mes erreurs en exercices » : les positions où tu t\'es trompé arrivent ici.'),
        h('button', { class: 'btn primary', onclick: () => nav.go('games') }, 'Choisir une partie')));
      under.replaceChildren();
      return;
    }
    const pending = list.filter((m) => !m.solved);
    M = (pending.length ? pending : list)[0];
    finished = false; failed = false;
    c = new Chess(M.fen);
    board.orientation(c.turn() === 'w' ? 'white' : 'black');
    setBanner(c.turn(), `${c.turn() === 'w' ? 'Les blancs' : 'Les noirs'} jouent : trouve mieux que ${sanFr(M.played)}`);
    board.set(c, { color: turnColor() });
    onUserMove = mistakeMove;
    renderMistakeSide();
    under.replaceChildren();
  }
  function renderMistakeSide(msg) {
    const done = T.mistakes.filter((m) => m.solved).length;
    side.replaceChildren(h('section', { class: 'panel', style: { padding: '18px', display: 'flex', flexDirection: 'column', gap: '12px' } },
      h('div', { class: 'label' }, `Mes erreurs · ${done} corrigée${done > 1 ? 's' : ''} sur ${T.mistakes.length}`),
      h('div', { class: 'progress' }, h('div', { style: { width: `${done / T.mistakes.length * 100}%` } })),
      h('div', { class: 'psub' }, `Partie du ${fmtDate(M.date)} contre ${M.opp} · tu avais joué ${sanFr(M.played)} (${M.cls === 'gaffe' ? 'gaffe' : 'erreur'})`),
      msg ? h('div', { style: { padding: '12px 14px', borderRadius: '10px', background: 'var(--panel2)', fontSize: '14px', lineHeight: '1.5', color: '#d3d0c9' }, html: msg }) : null,
      finished ? h('button', { class: 'btn primary', onclick: nextMistake }, 'Position suivante') :
        h('button', { class: 'btn', onclick: () => { finished = true; board.shapes([arrow(M.best, 'green')]); renderMistakeSide(`<b>Le meilleur coup :</b> ${pvToFr(M.fen, [M.best], 1)}`); } }, 'Voir le meilleur coup'),
      h('button', { class: 'btn ghost small', onclick: () => nav.go('analyse', { gameId: M.gameId, ply: M.ply }) }, 'Voir dans la partie'),
      h('button', { class: 'btn ghost small', onclick: () => { T.mistakes = T.mistakes.filter((x) => x.id !== M.id); store.saveTraining(); nextMistake(); renderModes(); } }, 'Retirer cette position')));
  }
  async function mistakeMove(m) {
    if (finished) return;
    let mv; try { mv = c.move(m); } catch { board.set(c, { color: turnColor() }); return; }
    const uci = mv.from + mv.to + (mv.promotion || '');
    board.set(c, { lastMove: [mv.from, mv.to] });
    let ok = uci === M.best;
    if (!ok) {
      renderMistakeSide('Je vérifie ton coup…');
      const before = await engines.analysis.search({ fen: M.fen, limit: { depth: 14 } });
      const after = await engines.analysis.search({ fen: c.fen(), limit: { depth: 14 } });
      if (destroyed || !before || !after || !before.lines.length) return;
      const sign = new Chess(M.fen).turn() === 'w' ? 1 : -1;
      const wb = winPct(sign * toCp(whiteScore(before.lines[0].score, M.fen)));
      const wa = after.lines.length ? winPct(sign * toCp(whiteScore(after.lines[0].score, c.fen()))) : (c.isCheckmate() ? 100 : 50);
      ok = wb - wa < 6;
    }
    if (ok) {
      finished = true; M.solved = true; store.saveTraining();
      setBanner('ok', 'Bien vu, c\'est nettement mieux !');
      renderMistakeSide(uci === M.best ? `${sanFr(mv.san)} est le meilleur coup.` : `${sanFr(mv.san)} convient. Le moteur préférait ${pvToFr(M.fen, [M.best], 1)}.`);
    } else {
      c.undo();
      setBanner('ko', 'Pas encore… cherche un autre coup');
      board.set(c, { color: turnColor() });
      renderMistakeSide(`${sanFr(mv.san)} n'est pas meilleur que le coup joué en partie.`);
    }
  }

  // ================= Finales =================
  let E = null, eThinking = false, eUserMoves = 0;
  function endgameList() {
    c = new Chess(ENDGAMES[0].fen); board.set(c, {});
    setBanner('w', 'Choisis une finale à travailler');
    under.replaceChildren();
    side.replaceChildren(h('section', { class: 'panel', style: { padding: '14px', display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: 'calc(100vh - 60px)', overflow: 'auto' } },
      h('div', { class: 'label', style: { padding: '4px' } }, 'Finales'),
      ...ENDGAMES.map((e) => {
        const st = T.endgames[e.id];
        return h('button', { class: 'mode', onclick: () => startEndgame(e), onmouseenter: () => { const x = new Chess(e.fen); board.orientation(e.side === 'w' ? 'white' : 'black'); board.set(x, {}); } },
          h('div', { class: 't', style: { display: 'flex', justifyContent: 'space-between', gap: '8px' } }, h('span', {}, e.title), st ? h('span', { style: { color: 'var(--good)' } }, '✓') : null),
          h('div', { class: 'd' }, `${e.goal === 'win' ? 'Gagner' : 'Annuler'} · ${e.level}`));
      })));
  }
  function startEndgame(e) {
    E = e; finished = false; eUserMoves = 0;
    c = new Chess(e.fen);
    board.orientation(e.side === 'w' ? 'white' : 'black');
    onUserMove = endgameMove;
    renderEndgameSide();
    syncEnd();
    if (c.turn() !== e.side) endgameEngine();
  }
  function syncEnd(last) {
    const mine = !finished && !eThinking && c.turn() === E.side;
    board.set(c, { color: mine ? (E.side === 'w' ? 'white' : 'black') : null, lastMove: last });
    setBanner(finished ? banner.className.includes('ok') ? 'ok' : 'ko' : E.side, finished ? banner.textContent : `${E.side === 'w' ? 'Blancs' : 'Noirs'} · objectif : ${E.goal === 'win' ? 'gagner' : 'faire nulle'}${E.goal === 'draw' ? ` (tenir ${E.hold || 30} coups)` : ''}`);
  }
  function renderEndgameSide(msg) {
    side.replaceChildren(h('section', { class: 'panel', style: { padding: '18px', display: 'flex', flexDirection: 'column', gap: '12px', lineHeight: '1.5' } },
      h('div', { class: 'label' }, `Finale · ${E.level}`), h('h2', {}, E.title),
      h('div', { style: { fontSize: '14px', color: '#d3d0c9' } }, E.desc),
      E.goal === 'draw' ? h('div', { class: 'psub' }, `Coups tenus : ${eUserMoves} / ${E.hold || 30}`) : h('div', { class: 'psub' }, `Coups joués : ${eUserMoves}`),
      msg ? h('div', { style: { padding: '12px 14px', borderRadius: '10px', background: 'var(--panel2)', fontSize: '14px' }, html: msg }) : null,
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: '10px' } },
        h('button', { class: 'btn', onclick: () => startEndgame(E) }, 'Recommencer'),
        h('button', { class: 'btn', onclick: endgameList }, 'Autres finales'))));
  }
  function endgameMove(m) {
    if (finished || eThinking || c.turn() !== E.side) return;
    let mv; try { mv = c.move(m); } catch { syncEnd(); return; }
    eUserMoves++;
    syncEnd([mv.from, mv.to]);
    if (endCheck()) return;
    endgameEngine();
  }
  async function endgameEngine() {
    eThinking = true; syncEnd();
    const r = await engines.play.search({ fen: c.fen(), limit: { movetime: 500 }, options: LEVELS[11].opts });
    eThinking = false;
    if (destroyed || !E || finished || !r || r.cancelled || !r.bestmove) return;
    const mv = c.move(uciToMove(r.bestmove));
    syncEnd([mv.from, mv.to]);
    renderEndgameSide();
    endCheck();
  }
  function endCheck() {
    const over = c.isGameOver();
    let ok = null, why = '';
    if (over) {
      if (c.isCheckmate()) { ok = c.turn() !== E.side && E.goal === 'win'; why = 'Échec et mat'; if (c.turn() === E.side) ok = false; }
      else { ok = E.goal === 'draw'; why = c.isStalemate() ? 'Pat' : c.isInsufficientMaterial() ? 'Matériel insuffisant' : c.isThreefoldRepetition() ? 'Répétition' : 'Règle des 50 coups'; }
    } else if (E.goal === 'draw' && eUserMoves >= (E.hold || 30)) {
      const m = material(c.fen()); const mine = E.side === 'w' ? m.w : m.b; const his = E.side === 'w' ? m.b : m.w;
      ok = his <= mine + 2; why = ok ? `${E.hold || 30} coups tenus` : 'L\'adversaire a pris l\'avantage décisif';
    }
    else if (E.goal === 'win' && eUserMoves >= (E.maxMoves || 60)) { ok = false; why = 'Trop de coups'; }
    if (ok === null) return false;
    finished = true;
    if (ok) { T.endgames[E.id] = Date.now(); store.saveTraining(); }
    banner.className = 'banner ' + (ok ? 'ok' : 'ko');
    banner.textContent = ok ? `Réussi ! ${why}` : `Raté : ${why}. Recommence !`;
    syncEnd();
    renderEndgameSide(ok ? 'Objectif atteint. Bravo !' : 'Objectif non atteint. Clique sur « Recommencer ».');
    renderModes();
    return true;
  }

  // ================= Démarrage =================
  function start() {
    engines.play.cancel(); engines.analysis.cancel();
    renderModes();
    board.shapes([]);
    if (mode === 'puzzles') nextPuzzle();
    else if (mode === 'mistakes') nextMistake();
    else if (mode === 'endgames') endgameList();
  }
  const onResize = () => board.cg.redrawAll();
  window.addEventListener('resize', onResize);
  loadData().then(() => { if (!destroyed) start(); });

  return { destroy() { destroyed = true; engines.play.cancel(); engines.analysis.cancel(); window.removeEventListener('resize', onResize); board.destroy(); view.remove(); } };
}
