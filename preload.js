const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('whackyHub', {
  // Per-game settings
  getGameSettings: () => ipcRenderer.invoke('get-game-settings'),
  getGamesReadiness: () => ipcRenderer.invoke('get-games-readiness'),
  setGameSetting: (gameId, settings) => ipcRenderer.invoke('set-game-setting', gameId, settings),
  autoDetectGamePaths: () => ipcRenderer.invoke('auto-detect-game-paths'),
  autoDetectGameSetting: (gameId) => ipcRenderer.invoke('auto-detect-game-setting', gameId),
  getGamesRoot: () => ipcRenderer.invoke('get-games-root'),
  setGamesRoot: (root) => ipcRenderer.invoke('set-games-root', root),

  // Game icons
  getGameIcons: () => ipcRenderer.invoke('get-game-icons'),
  refreshGameIcons: () => ipcRenderer.invoke('refresh-game-icons'),

  // Host config
  getConfigStatus: () => ipcRenderer.invoke('get-config-status'),
  importCloudflareConfig: () => ipcRenderer.invoke('import-cloudflare-config'),
  openConfigFolder: () => ipcRenderer.invoke('open-config-folder'),

  // Tunnel daemon
  getTunnelStatus: () => ipcRenderer.invoke('get-tunnel-status'),

  // Updates
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  getUpdateState: () => ipcRenderer.invoke('get-update-state'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  clearSkippedVersion: () => ipcRenderer.invoke('clear-skipped-version'),

  // Cloudflare tunnel setup
  openTunnelSetup: () => ipcRenderer.invoke('open-tunnel-setup'),
  getTunnelSetupContext: () => ipcRenderer.invoke('get-tunnel-setup-context'),
  runShellCommand: (command, cwd) => ipcRenderer.invoke('run-shell-command', command, cwd),
  runCloudflaredCommand: (args, timeout) => ipcRenderer.invoke('run-cloudflared-command', args, timeout),
  checkFileExists: (filePath) => ipcRenderer.invoke('check-file-exists', filePath),
  getHomePath: () => ipcRenderer.invoke('get-home-path'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  saveCloudflareConfig: (config) => ipcRenderer.invoke('save-cloudflare-config', config),
  deployWorker: (options) => ipcRenderer.invoke('deploy-worker', options),
  restartTunnelDaemon: () => ipcRenderer.invoke('restart-tunnel-daemon'),
  finishTunnelSetup: (data) => ipcRenderer.invoke('finish-tunnel-setup', data),
  onTunnelSetupComplete: (callback) => {
    const listener = (_, data) => callback(data);
    ipcRenderer.on('tunnel-setup-complete', listener);
    return () => ipcRenderer.removeListener('tunnel-setup-complete', listener);
  },
  cfApiGet: (accountId, apiToken, apiPath) => ipcRenderer.invoke('cf-api-get', accountId, apiToken, apiPath),
  cfApiPost: (accountId, apiToken, apiPath, body) => ipcRenderer.invoke('cf-api-post', accountId, apiToken, apiPath, body),
  cfApiPutForm: (accountId, apiToken, apiPath, body) => ipcRenderer.invoke('cf-api-put-form', accountId, apiToken, apiPath, body),
  cfApiDelete: (accountId, apiToken, apiPath) => ipcRenderer.invoke('cf-api-delete', accountId, apiToken, apiPath),

  // Game control
  startGame: (gameId) => {
    console.log('[PRELOAD] Calling startGame for:', gameId);
    return ipcRenderer.invoke('start-game', gameId);
  },
  stopGame: (gameId) => ipcRenderer.invoke('stop-game', gameId),
  stopAllGames: () => ipcRenderer.invoke('stop-all-games'),

  // File dialog - call through IPC
  showOpenDialog: (options) => ipcRenderer.invoke('show-open-dialog', options),
});
