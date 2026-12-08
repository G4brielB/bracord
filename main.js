const { app, BrowserWindow, desktopCapturer, session, ipcMain } = require('electron');
const path = require('path');

// Precisa vir ANTES do app ficar pronto
app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
app.commandLine.appendSwitch('ozone-platform-hint', 'auto');

const isWin = process.platform === 'win32';
let mainWin = null;

// ---------- Seletor próprio (Windows) ----------
let picker = null; // { win, list, finish }

const fromPicker = (e) => picker && e.sender === picker.win.webContents;
ipcMain.handle('picker:list', (e) => (fromPicker(e) ? picker.list : []));
ipcMain.on('picker:choose', (e, id) => fromPicker(e) && picker.finish(id));
ipcMain.on('picker:cancel', (e) => fromPicker(e) && picker.finish(null));

async function pickSource(parent) {
  if (picker) return null; // já existe um seletor aberto

  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true,
  });

  const list = sources
    .map((s) => ({
      id: s.id,
      name: s.name,
      type: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL(),
      icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
    }))
    .sort((a, b) => (a.type === b.type ? 0 : a.type === 'screen' ? -1 : 1));

  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 780,
      height: 580,
      minWidth: 560,
      minHeight: 400,
      parent,
      modal: true,
      title: 'Escolha o que compartilhar',
      backgroundColor: '#1a1c20',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
      },
    });
    win.setMenu(null);

    const finish = (id) => {
      if (!picker || picker.win !== win) return;
      picker = null;
      resolve(id ? sources.find((s) => s.id === id) || null : null);
      if (!win.isDestroyed()) win.close();
    };

    picker = { win, list, finish };
    win.on('closed', () => finish(null)); // fechou no X = cancelou
    win.loadFile('picker.html');
  });
}

// ---------- Compartilhamento de tela ----------
app.whenReady().then(() => {
  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        if (isWin) {
          const source = await pickSource(mainWin);
          if (!source) return callback({}); // cancelado
          return callback({ video: source, audio: 'loopback' });
        }

        // Linux/Wayland: o portal do KDE mostra o seletor
        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
        });
        if (!sources.length) return callback({});
        callback({ video: sources[0], audio: 'loopback' });
      } catch (err) {
        console.error('Erro no compartilhamento:', err);
        callback({});
      }
    },
    { useSystemPicker: !isWin }
  );

  mainWin = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 800,
    minHeight: 520,
    title: 'Bracord',
    backgroundColor: '#1a1c20',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true },
  });
  mainWin.loadFile('index.html');
});

app.on('window-all-closed', () => app.quit());