// Données persistantes (dans le dossier utilisateur de l'application)
const api = window.api || {
  get: async (n, f) => { try { return JSON.parse(localStorage.getItem(n)) ?? f; } catch { return f; } },
  set: async (n, d) => { localStorage.setItem(n, JSON.stringify(d)); return true; },
  // Version web : choix d'un fichier sur l'appareil
  openPGN: () => new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.pgn,application/x-chess-pgn,text/plain';
    inp.onchange = async () => { const f = inp.files && inp.files[0]; resolve(f ? await f.text() : null); };
    inp.click();
  }),
  // Version web : partage (iPhone, Android) ou téléchargement
  savePGN: async (text, name) => {
    const file = new File([text], name, { type: 'application/x-chess-pgn' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return true; }
    } catch (e) { if (e && e.name === 'AbortError') return false; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return true;
  }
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
