// Point d'entrée de l'interface
import { store, api } from './store.js';
import { nav, toast, confirmBox } from './shared.js';
import { h, $$, setOpenings } from './util.js';
import { playView } from './play.js';
import { analyseView } from './analyse.js';
import { gamesView } from './games.js';
import { trainView } from './train.js';

let current = null;
let currentRoute = null;
const ROUTES = { play: playView, analyse: analyseView, games: gamesView, train: trainView, settings: settingsView };

function go(route, params = {}) {
  if (current && current.destroy) current.destroy();
  const root = document.getElementById('view');
  root.replaceChildren();
  root.scrollTop = 0;
  currentRoute = route;
  $$('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.route === route);
    if (b.dataset.route === route) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  current = ROUTES[route](root, params) || null;
}
nav.go = go;

function applyLook() {
  document.body.classList.remove('theme-vert', 'theme-bleu');
  if (store.settings.theme === 'vert') document.body.classList.add('theme-vert');
  if (store.settings.theme === 'bleu') document.body.classList.add('theme-bleu');
  document.body.classList.toggle('no-coords', !store.settings.coords);
}

function settingsView(root) {
  const s = store.settings;
  const name = h('input', { type: 'text', value: s.name, 'aria-label': 'Ton nom', style: { width: '100%' } });
  const theme = h('select', { 'aria-label': 'Couleurs de l\'échiquier' },
    ...[['bois', 'Bois (par défaut)'], ['vert', 'Vert tournoi'], ['bleu', 'Bleu ardoise']].map(([v, l]) => h('option', { value: v, selected: s.theme === v }, l)));
  const coords = h('input', { type: 'checkbox', checked: s.coords });
  const save = async () => {
    const oldName = s.name;
    s.name = name.value.trim() || 'Moi';
    s.theme = theme.value; s.coords = coords.checked;
    if (oldName !== s.name) {
      for (const g of store.games) {
        if (g.userColor === 'w' && g.white === oldName) g.white = s.name;
        if (g.userColor === 'b' && g.black === oldName) g.black = s.name;
      }
      await store.saveGames();
    }
    await store.saveSettings();
    applyLook();
    toast('Réglages enregistrés');
  };
  const reset = async () => {
    if (!await confirmBox('Remettre l\'entraînement à zéro ?', 'Ton niveau de problèmes, tes statistiques et ta liste « Mes erreurs » seront effacés. Tes parties sont conservées.', 'Remettre à zéro', true)) return;
    store.training = { rating: 1200, history: [], themes: {}, done: {}, mistakes: [], endgames: {}, streak: 0 };
    await store.saveTraining();
    toast('Entraînement remis à zéro');
  };
  const view = h('div', { class: 'view', style: { justifyContent: 'flex-start' } },
    h('div', { style: { maxWidth: '640px', width: '100%', display: 'flex', flexDirection: 'column', gap: '18px' } },
      h('h1', {}, 'Réglages'),
      h('section', { class: 'panel', style: { padding: '20px', display: 'flex', flexDirection: 'column', gap: '18px' } },
        h('div', { class: 'field' }, h('div', { class: 'label' }, 'Ton nom (utilisé dans les parties)'), name),
        h('div', { class: 'field' }, h('div', { class: 'label' }, 'Couleurs de l\'échiquier'), theme),
        h('label', { class: 'check' }, coords, 'Afficher les coordonnées (a-h, 1-8)'),
        h('div', {}, h('button', { class: 'btn primary', onclick: save }, 'Enregistrer'))),
      h('section', { class: 'panel', style: { padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { class: 'label' }, 'Entraînement'),
        h('div', { class: 'muted' }, `Niveau problèmes : ${Math.round(store.training.rating)} · ${Object.keys(store.training.done).length} problèmes faits`),
        h('div', {}, h('button', { class: 'btn danger', onclick: reset }, 'Remettre l\'entraînement à zéro'))),
      h('section', { class: 'panel', style: { padding: '20px', display: 'flex', flexDirection: 'column', gap: '8px', lineHeight: '1.5' } },
        h('div', { class: 'label' }, 'À propos'),
        h('div', {}, 'Échiquier 0.2.0 (bêta) — logiciel d\'échecs personnel, fonctionne sans Internet.'),
        h('div', { class: 'muted', style: { fontSize: '13px' } },
          'Moteur Stockfish 16 (licence GPL v3, stockfishchess.org) en WebAssembly via stockfish.js. Échiquier interactif chessground (GPL v3, lichess.org). Règles chess.js (licence BSD). Noms d\'ouvertures : base lichess chess-openings (domaine public, CC0). Pièces « cburnett » (licence GPL v2+). Problèmes tactiques générés et vérifiés avec Stockfish.'))));
  root.append(view);
  return { destroy() { view.remove(); } };
}

async function boot() {
  await store.load();
  try {
    const r = await fetch('data/openings.json');
    setOpenings(await r.json());
  } catch (e) { console.warn('Ouvertures indisponibles', e); }
  applyLook();
  $$('.nav-item').forEach((b) => b.addEventListener('click', () => go(b.dataset.route)));
  go('play');
  // Version web installable : fonctionnement hors ligne
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
