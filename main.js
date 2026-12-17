'use strict';

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const { ZkService } = require('./zk-service');

const zk = new ZkService();
let mainWindow = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function broadcast(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

zk.on('state', (status) => broadcast('zk:state', status));
zk.on('event', (event) => broadcast('zk:event', event));

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0d1117',
    title: 'ZooKeeper Manager',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function handle(channel, handler) {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      return { ok: true, data: await handler(payload, event) };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: error && error.code,
          message: (error && error.message) || String(error)
        }
      };
    }
  });
}

handle('zk:connect', (payload) => zk.connect(payload));
handle('zk:disconnect', () => zk.disconnect());
handle('zk:status', () => zk.getStatus());
handle('zk:children', (payload) => zk.children(payload));
handle('zk:node', (payload) => zk.node(payload));
handle('zk:setData', (payload) => zk.setData(payload));
handle('zk:create', (payload) => zk.create(payload));
handle('zk:remove', (payload) => zk.remove(payload));
handle('zk:search', (payload) => zk.search(payload));
handle('zk:serverStats', () => zk.serverStats());

handle('zk:export', async (payload) => {
  const { json, count } = await zk.buildExport(payload);
  const defaultName = `zk-export-${(payload && payload.path && payload.path.path) || 'root'}-${Date.now()}.json`
    .replace(/[^a-zA-Z0-9._-]+/g, '_');
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: '导出 ZooKeeper 子树',
    defaultPath: defaultName,
    filters: [{ name: 'JSON 文件', extensions: ['json'] }]
  });
  if (canceled || !filePath) {
    return { canceled: true };
  }
  fs.writeFileSync(filePath, json, 'utf8');
  return { canceled: false, filePath, count };
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  zk.close();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  zk.close();
});
