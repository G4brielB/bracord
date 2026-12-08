const { app, BrowserWindow, desktopCapturer, session } = require('electron');

// Precisa vir ANTES do app ficar pronto
app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
app.commandLine.appendSwitch('ozone-platform-hint', 'auto');

app.whenReady().then(() => {
  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
      });
      if (!sources.length) return callback({});
      callback({ video: sources[0], audio: 'loopback' });
    },
    { useSystemPicker: true }
  );

  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 800,
    minHeight: 520,
    title: 'Bracord',
    backgroundColor: '#1a1c20',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true },
  });
  win.loadFile('index.html');
});

app.on('window-all-closed', () => app.quit());