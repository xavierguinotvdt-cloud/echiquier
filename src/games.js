// Écran « Mes parties »
import { Chess } from 'chess.js';
import { Board } from './board.js';
import { store, api } from './store.js';
import { nav, toast, confirmBox } from './shared.js';
import { h, fmtDate, splitPgn, gameToPgn, findOpening, uid, cleanPgn } from './util.js';

export function gamesView(root) {
  let q = '', fRes = 'all', fSrc = 'all', sel = store.games[0] ? store.games[0].id : null;
  const view = h('div', { class: 'view', style: { flexDirection: 'column', alignItems: 'stretch', gap: '18px' } });
  root.append(view);

  const fileImport = async () => {
    const text = await api.openPGN();
    if (!text) return;
    const chunks = splitPgn(text);
    let ok = 0, bad = 0;
    const me = store.settings.name;
    for (const ch of chunks) {
      try {
        const c = new Chess(); c.loadPgn(cleanPgn(ch));
        const hd = c.header();
        const moves = c.history();
        if (!moves.length) { bad++; continue; }
        const op = findOpening(hd.FEN || null, moves);
        const d = hd.Date && /^\d{4}\.\d{2}\.\d{2}$/.test(hd.Date) ? new Date(hd.Date.replace(/\./g, '-') + 'T12:00:00').getTime() : Date.now();
        store.games.push({
          id: uid(), date: d, white: hd.White || '?', black: hd.Black || '?', result: hd.Result || '*', moves,
          startFen: hd.FEN || null, eco: hd.ECO || (op && op.eco) || '', opening: hd.Opening || (op && op.name) || '',
          timeControl: hd.TimeControl || '-', tcLabel: hd.TimeControl || '', event: hd.Event || '', site: hd.Site || '',
          userColor: hd.White === me ? 'w' : hd.Black === me ? 'b' : null, source: 'import', termination: hd.Termination || ''
        });
        ok++;
      } catch { bad++; }
    }
    store.games.sort((a, b) => b.date - a.date);
    await store.saveGames();
    toast(`${ok} partie${ok > 1 ? 's' : ''} importée${ok > 1 ? 's' : ''}${bad ? ` · ${bad} illisible${bad > 1 ? 's' : ''}` : ''}`);
    render();
  };
  const fileExport = async () => {
    const list = filtered();
    if (!list.length) { toast('Aucune partie à exporter.'); return; }
    const okk = await api.savePGN(list.map(gameToPgn).join('\n'), `mes-parties-${new Date().toISOString().slice(0, 10)}.pgn`);
    if (okk) toast(`${list.length} partie${list.length > 1 ? 's' : ''} exportée${list.length > 1 ? 's' : ''}`);
  };

  function outcome(g) {
    if (g.result === '1/2-1/2') return 'd';
    if (!g.userColor || g.result === '*') return null;
    const win = (g.result === '1-0' && g.userColor === 'w') || (g.result === '0-1' && g.userColor === 'b');
    return win ? 'w' : 'l';
  }
  function filtered() {
    const t = q.trim().toLowerCase();
    return store.games.filter((g) => {
      if (fSrc !== 'all' && (g.source || 'jeu') !== fSrc) return false;
      if (fRes !== 'all' && outcome(g) !== fRes) return false;
      if (!t) return true;
      return [g.white, g.black, g.opening, g.eco, g.event].some((x) => (x || '').toLowerCase().includes(t));
    });
  }

  const search = h('input', { type: 'search', placeholder: 'Joueur, ouverture, code ECO…', 'aria-label': 'Rechercher une partie', style: { flex: '1', minWidth: '220px' }, oninput: (e) => { q = e.target.value; renderTable(); } });
  const selRes = h('select', { 'aria-label': 'Filtrer par résultat', onchange: (e) => { fRes = e.target.value; renderTable(); } },
    h('option', { value: 'all' }, 'Tous les résultats'), h('option', { value: 'w' }, 'Gagnées'), h('option', { value: 'l' }, 'Perdues'), h('option', { value: 'd' }, 'Nulles'));
  const selSrc = h('select', { 'aria-label': 'Filtrer par origine', onchange: (e) => { fSrc = e.target.value; renderTable(); } },
    h('option', { value: 'all' }, 'Toutes les parties'), h('option', { value: 'jeu' }, 'Contre l\'ordinateur'), h('option', { value: 'import' }, 'Importées'));

  const tableBox = h('div', { class: 'panel games-table', style: { flex: '1', overflow: 'auto', minWidth: '0' } });
  const preview = h('aside', { class: 'panel games-preview', style: { width: '340px', flex: 'none', padding: '18px', display: 'flex', flexDirection: 'column', gap: '14px' } });
  let mini = null;

  view.append(
    h('div', { style: { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } },
      h('div', {}, h('h1', {}, 'Mes parties'), h('div', { class: 'muted', style: { marginTop: '4px' } }, 'Tes parties contre l\'ordinateur sont enregistrées automatiquement.')),
      h('div', { style: { display: 'flex', gap: '10px' } },
        h('button', { class: 'btn ghost', onclick: fileExport }, 'Exporter en PGN'),
        h('button', { class: 'btn primary', onclick: fileImport }, 'Importer des parties (PGN)'))),
    h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } }, search, selRes, selSrc),
    h('div', { class: 'games-split', style: { display: 'flex', gap: '20px', minHeight: '0', height: 'calc(100vh - 220px)' } }, tableBox, preview));

  function renderTable() {
    const list = filtered();
    if (!list.length) {
      tableBox.replaceChildren(h('div', { class: 'empty' }, store.games.length ? 'Aucune partie ne correspond à ta recherche.' : 'Pas encore de partie. Joue contre l\'ordinateur ou importe un fichier PGN.'));
      renderPreview(null); return;
    }
    if (!list.find((g) => g.id === sel)) sel = list[0].id;
    const rows = list.map((g) => {
      const o = outcome(g);
      return h('tr', { class: 'row' + (g.id === sel ? ' sel' : ''), tabindex: 0, onclick: () => { sel = g.id; renderTable(); }, onkeydown: (e) => { if (e.key === 'Enter') { sel = g.id; renderTable(); } } },
        h('td', { style: { color: 'var(--muted)', whiteSpace: 'nowrap', paddingLeft: '16px' } }, fmtDate(g.date)),
        h('td', {}, g.white), h('td', {}, g.black),
        h('td', { class: o === 'w' ? 'res-w' : o === 'l' ? 'res-l' : 'res-d', style: { whiteSpace: 'nowrap' } }, g.result === '1/2-1/2' ? '½-½' : g.result),
        h('td', {}, g.eco ? h('span', { class: 'psub', style: { marginRight: '6px' } }, g.eco) : null, g.opening || '—'),
        h('td', { class: 'muted' }, Math.ceil(g.moves.length / 2)),
        h('td', {}, g.analysis && g.userColor ? `${g.analysis.stats[g.userColor].acc} %` : g.analysis ? 'analysée' : '—'));
    });
    tableBox.replaceChildren(h('table', { class: 'games' },
      h('thead', {}, h('tr', {}, ...['Date', 'Blancs', 'Noirs', 'Rés.', 'Ouverture', 'Coups', 'Précision'].map((t, i) => h('th', { style: i === 0 ? { paddingLeft: '16px' } : {} }, t)))),
      h('tbody', {}, ...rows)));
    renderPreview(store.game(sel));
  }

  function renderPreview(g) {
    if (mini) { mini.destroy(); mini = null; }
    if (!g) { preview.replaceChildren(h('div', { class: 'muted' }, 'Sélectionne une partie.')); return; }
    const c = new Chess(g.startFen || undefined);
    for (const s of g.moves) { try { c.move(s); } catch { break; } }
    const holder = h('div', { style: { width: '304px', height: '304px' } });
    preview.replaceChildren(h('div', { class: 'label' }, 'Aperçu · position finale'), holder,
      h('div', {}, h('div', { class: 'pname' }, `${g.white} – ${g.black} · ${g.result === '1/2-1/2' ? '½-½' : g.result}`),
        h('div', { class: 'psub', style: { marginTop: '2px' } }, [g.opening, `${Math.ceil(g.moves.length / 2)} coups`, g.tcLabel].filter(Boolean).join(' · '))),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
        g.termination ? h('span', { class: 'chip' }, g.termination) : null,
        g.analysis ? h('span', { class: 'chip' }, 'Analysée') : null,
        g.source === 'import' ? h('span', { class: 'chip' }, 'Importée') : null),
      h('div', { style: { flex: '1' } }),
      h('button', { class: 'btn primary', onclick: () => nav.go('analyse', { gameId: g.id }) }, 'Analyser cette partie'),
      h('button', { class: 'btn ghost', onclick: () => nav.go('play', { fen: c.isGameOver() ? (g.startFen || new Chess().fen()) : c.fen() }) }, c.isGameOver() ? 'Rejouer la position de départ' : 'Rejouer depuis cette position'),
      h('button', { class: 'btn danger small', onclick: async () => {
        if (!await confirmBox('Supprimer cette partie ?', `${g.white} – ${g.black}, ${fmtDate(g.date)}. Cette suppression est définitive.`, 'Supprimer', true)) return;
        store.games = store.games.filter((x) => x.id !== g.id);
        await store.saveGames(); toast('Partie supprimée'); renderTable();
      } }, 'Supprimer'));
    mini = new Board(holder, { viewOnly: true, coordinates: false, orientation: g.userColor === 'b' ? 'black' : 'white' });
    mini.set(c, {});
  }

  function render() { renderTable(); }
  render();
  return { destroy() { if (mini) mini.destroy(); view.remove(); } };
}
