import path from 'node:path';
import { app, BrowserWindow, shell } from 'electron';
import { initializeAppServices, type AppServices } from './ipc';
import { buildPiModelsRuntime, DEEPSEEK_PUBLIC_BASE_URL } from './agent/providerRegistry';
import { findExistingBtopDir } from './ssh/btopProvisioner';

let mainWindow: BrowserWindow | null = null;
let services: AppServices | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    title: 'SSH-Dispatch',
    backgroundColor: '#090d16',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('otpauth://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  if (process.env.SSH_DISPATCH_SMOKE_TEST === '1') {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const runtime = await buildPiModelsRuntime({
          type: 'deepseek',
          enabled: true,
          apiKey: 'smoke-test-key',
          baseUrl: DEEPSEEK_PUBLIC_BASE_URL,
          selectedModel: 'deepseek-chat',
          discoveredModels: []
        });
        if (!runtime?.model?.id || runtime.model.contextWindow !== 1_000_000) {
          throw new Error('Unexpected Pi runtime model configuration');
        }
        await findExistingBtopDir();
        console.log('SMOKE_TEST_OK');
        app.quit();
      } catch (err) {
        console.error('SMOKE_TEST_FAILED:', err);
        app.exit(1);
      }
    });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Register custom protocol for 1Password Passkey loopback return
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('ssh-dispatch', process.execPath, [path.resolve(process.argv[1])]);
  }
} else {
  app.setAsDefaultProtocolClient('ssh-dispatch');
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('open-url', (event) => {
    event.preventDefault();
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const dataDir = path.join(app.getPath('userData'), 'vault-data');
    services = await initializeAppServices({
      dataDir,
      getMainWindow: () => mainWindow
    });

    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });
}

app.on('before-quit', async () => {
  const svc = services;
  services = null;
  if (svc) {
    svc.vault.lock();
    await svc.shutdown();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
