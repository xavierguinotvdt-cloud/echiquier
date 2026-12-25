// Données persistantes (dans le dossier utilisateur de l'application)
const api = window.api || {
  get: async (n, f) => { try { return JSON.parse(localStorage.getItem(n)) ?? f; } catch { return f; } },
  set: async (n, d) => { localStorage.setItem(n, JSON.stringify(d)); return true; },
  openPGN: async () => null, savePGN: async () => false
};
export { api };

export const store = {
  settings: { name: 'Moi', level: 6, tc: '10+5', color: 'w', coach: true, theme: 'bois', coords: true },
  games: [],
  current: null,
  training: { rating: 1200, history: [], themes: {}, done: {}, mistakes: [], endgames: {}, streak: 0 },
  async load() {
    this.settings = Object.assign(this.settings, await api.get('settings.json', {}));
    this.games = await api.get('games.json', []);
    this.current = await api.get('current.json', null);
    this.training = Object.assign(this.training, await api.get('training.json', {}));
  },
  saveSettings() { return api.set('settings.json', this.settings); },
  saveGames() { return api.set('games.json', this.games); },
  saveCurrent() { return api.set('current.json', this.current); },
  saveTraining() { return api.set('training.json', this.training); },
  game(id) { return this.games.find((g) => g.id === id); }
};
