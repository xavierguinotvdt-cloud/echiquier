// Échiquier — processus principal Electron
const { app, BrowserWindow, protocol, net, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
]);

// Le nom accentué de l'application ne doit pas apparaître dans l'en-tête User-Agent
app.commandLine.appendSwitch('disable-component-update');
app.setName('Échiquier');
app.setPath('userData', path.join(app.getPath('appData'), 'Echiquier'));
app.userAgentFallback = app.userAgentFallback.replace(/[^\x20-\x7e]+/g, 'E');

const RENDERER = path.join(__dirname, 'renderer');
const userDir = () => app.getPath('userData');
const fileOf = (name) => path.join(userDir(), name);

function readJSON(name, fallback) {
  try { return JSON.parse(fs.readFileSync(fileOf(name), 'utf8')); } catch { return fallback; }
}
function writeJSON(name, data) {
  fs.mkdirSync(userDir(), { recursive: true });
  const tmp = fileOf(name + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, fileOf(name));
  return true;
}

// Mode test (développement) : exécute un scénario et enregistre des captures d'écran
async function runTest(win) {
  const steps = JSON.parse(fs.readFileSync(process.env.ECHIQUIER_TEST, 'utf8'));
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('[console]', msg); });
  await new Promise((r) => win.webContents.once('did-finish-load', r));
  for (const st of steps) {
    if (st.wait) await new Promise((r) => setTimeout(r, st.wait));
    if (st.js) { try { const v = await win.webContents.executeJavaScript(st.js); if (v !== undefined) console.log('[js]', JSON.stringify(v)); } catch (e) { console.log('[js error]', e.message); } }
    if (st.shot) { const img = await win.webContents.capturePage(); fs.writeFileSync(st.shot, img.toPNG()); console.log('[shot]', st.shot); }
  }
  app.quit();
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1180, minHeight: 760,
    backgroundColor: '#15171c', title: 'Échiquier', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.once('ready-to-show', () => win.show());
  if (process.env.ECHIQUIER_TEST) runTest(win);
  win.loadURL('app://local/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  return win;
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const full = path.normalize(path.join(RENDERER, rel));
    if (!full.startsWith(RENDERER)) return new Response('Interdit', { status: 403 });
    return net.fetch(pathToFileURL(full).toString());
  });

  ipcMain.handle('store:get', (_e, name, fallback) => readJSON(name, fallback));
  ipcMain.handle('store:set', (_e, name, data) => writeJSON(name, data));
  ipcMain.handle('pgn:open', async () => {
    const r = await dialog.showOpenDialog({ title: 'Importer des parties', filters: [{ name: 'Parties PGN', extensions: ['pgn', 'txt'] }], properties: ['openFile', 'multiSelections'] });
    if (r.canceled) return null;
    return r.filePaths.map((p) => fs.readFileSync(p, 'utf8')).join('\n\n');
  });
  ipcMain.handle('pgn:save', async (_e, text, suggested) => {
    const r = await dialog.showSaveDialog({ title: 'Exporter en PGN', defaultPath: suggested || 'mes-parties.pgn', filters: [{ name: 'Parties PGN', extensions: ['pgn'] }] });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, text, 'utf8');
    return true;
  });

  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: 'Fichier', submenu: [isMac ? { role: 'close', label: 'Fermer' } : { role: 'quit', label: 'Quitter' }] },
    { label: 'Édition', submenu: [{ role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' }, { role: 'selectAll', label: 'Tout sélectionner' }] },
    { label: 'Affichage', submenu: [{ role: 'reload', label: 'Recharger' }, { role: 'togglefullscreen', label: 'Plein écran' }, { role: 'resetZoom', label: 'Taille réelle' }, { role: 'zoomIn', label: 'Zoom avant' }, { role: 'zoomOut', label: 'Zoom arrière' }, { type: 'separator' }, { role: 'toggleDevTools', label: 'Outils de développement' }] }
  ]));

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
