const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const TUNNEL_DAEMON_PORT = 8787;
const TUNNEL_DAEMON_URL = `http://127.0.0.1:${TUNNEL_DAEMON_PORT}`;
const DEFAULT_WORKER_NAME = 'whacky-hub';
const WORKER_COMPATIBILITY_DATE = '2026-11-29';
const LEGACY_CONFIG_PATH = path.join(__dirname, 'game-paths.json');
const ICONS_DIR = path.join(__dirname, 'Icons');
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg', '.avif']);
const GAME_ICON_ALIASES = {
  'dub': ['whackydub', 'dub'],
  'pedia': ['whackypedia', 'pedia'],
  'pics': ['whackypics', 'instawhack', 'pics'],
  'tube': ['whackytube', 'tube'],
  'wilty': ['wilty', 'wouldilietoyou', 'wouldilie'],
};
const GAME_ID_MAP = {
  'dub': { name: 'Whacky Dub', dir: 'Whacky Dub', exeName: 'WhackyDub.exe', buildArgs: ['--local'], port: 3000, hostPort: 3001 },
  'pedia': { name: 'Whackypedia', dir: 'Whackypedia', exeName: 'Whackypedia.exe', buildArgs: [], port: 3000, hostPort: 3001 },
  'pics': { name: 'Whacky Pics', dir: 'Whacky Pics', exeName: 'WhackyPics.exe', buildArgs: [], port: 3000, hostPort: 3001 },
  'tube': { name: 'Whacky Tube', dir: 'WhackyTube', exeName: 'WhackyTube.exe', buildArgs: [], port: 3000, hostPort: 3001 },
  'wilty': { name: 'Would I Lie To You?', dir: 'WILTY', exeName: 'WILTY.exe', buildArgs: ['--local'], port: 3000, hostPort: 3001 },
};
const GAME_DETECTION_ALIASES = Object.fromEntries(
  Object.keys(GAME_ID_MAP).map((id) => [id, [
    GAME_ID_MAP[id].name,
    GAME_ID_MAP[id].dir,
    ...(GAME_ICON_ALIASES[id] || []),
  ]])
);
const HUB_PORTS = [...new Set([
  ...Object.values(GAME_ID_MAP).flatMap((game) => [game.port, game.hostPort]),
  TUNNEL_DAEMON_PORT,
])];

let mainWindow = null;
let tunnelDaemon = null;
let tunnelSetupWindow = null;
let pendingTunnelSetup = null;
let gameProcesses = {};
let gameSettings = {};
let startupComplete = false;
let quitting = false;
let shutdownInProgress = null;

function configDir() {
  return app.getPath('userData');
}

function configFilePath() {
  return path.join(configDir(), 'game-paths.json');
}

function userCloudflareConfigPath() {
  return path.join(configDir(), 'cloudflare-config.json');
}

function cloudflareConfigPath() {
  const userPath = userCloudflareConfigPath();
  if (fs.existsSync(userPath)) return userPath;
  if (!app.isPackaged) {
    const legacyPath = path.join(__dirname, 'cloudflare-config.json');
    if (fs.existsSync(legacyPath)) return legacyPath;
  }
  return userPath;
}

function readCloudflareConfig() {
  try {
    return JSON.parse(fs.readFileSync(cloudflareConfigPath(), 'utf-8'));
  } catch {
    return {};
  }
}

function writeCloudflareConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { ok: false, error: 'Invalid config' };
  }
  try {
    const merged = { ...readCloudflareConfig(), ...config };
    fs.mkdirSync(configDir(), { recursive: true });
    const target = userCloudflareConfigPath();
    fs.writeFileSync(target, JSON.stringify(merged, null, 2));
    return { ok: true, path: target };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function updateSettingsPath() {
  return path.join(configDir(), 'update-settings.json');
}

function readUpdateSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(updateSettingsPath(), 'utf-8'));
    return {
      skippedVersion: typeof raw.skippedVersion === 'string' ? raw.skippedVersion : null,
      lastCheckAt: typeof raw.lastCheckAt === 'string' ? raw.lastCheckAt : null,
    };
  } catch {
    return { skippedVersion: null, lastCheckAt: null };
  }
}

function writeUpdateSettings(settings) {
  try {
    fs.mkdirSync(configDir(), { recursive: true });
    fs.writeFileSync(updateSettingsPath(), JSON.stringify({
      skippedVersion: settings.skippedVersion || null,
      lastCheckAt: settings.lastCheckAt || null,
    }, null, 2));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function resolveDaemonPath() {
  const candidates = [];
  if (app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'tunnel-manager.js'));
  }
  candidates.push(path.join(__dirname, 'tunnel-manager.js'));
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function resolveIconPath() {
  if (app.isPackaged) {
    const packaged = path.join(process.resourcesPath, 'icon.ico');
    if (fs.existsSync(packaged)) return packaged;
  }
  return path.join(__dirname, 'build', 'icon.ico');
}

// Resolve cloudflared the same way the tunnel daemon does.
function cloudflaredCandidates() {
  const candidates = [];
  if (process.env.CLOUDFLARED_BIN) candidates.push(process.env.CLOUDFLARED_BIN);
  candidates.push(path.join(configDir(), 'cloudflared.exe'));
  if (app.isPackaged) candidates.push(path.join(process.resourcesPath, 'cloudflared.exe'));
  candidates.push(path.join(__dirname, 'vendor', 'cloudflared.exe'));
  candidates.push(path.join(__dirname, 'cloudflared.exe'));
  candidates.push(path.join(__dirname, 'cloudflared'));
  candidates.push(path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'));
  candidates.push('C:\\Program Files\\cloudflared\\cloudflared.exe');
  candidates.push('C:\\Program Files (x86)\\cloudflared\\cloudflared.exe');
  candidates.push('C:\\ProgramData\\chocolatey\\bin\\cloudflared.exe');
  return candidates;
}

function resolveCloudflaredBinary() {
  for (const candidate of cloudflaredCandidates()) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {}
  }
  return 'cloudflared';
}

function runProcess(file, args, options = {}) {
  return new Promise((resolve) => {
    const timeout = options.timeout || 120000;
    let child;
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timer = null;

    const finish = (extra) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ stdout, stderr, ...extra });
    };

    try {
      child = spawn(file, args || [], {
        cwd: options.cwd || os.homedir(),
        windowsHide: true,
        shell: !!options.shell,
        env: { ...process.env },
      });
    } catch (e) {
      resolve({ ok: false, stdout, stderr: e.message, code: null });
      return;
    }

    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({
        ok: false,
        code: null,
        timedOut: true,
        stderr: stderr + (stderr ? '\n' : '') + 'Command timed out after ' + timeout + 'ms',
      });
    }, timeout);

    if (child.stdout) child.stdout.on('data', (d) => { stdout += d.toString(); });
    if (child.stderr) child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => {
      finish({ ok: false, code: null, stderr: stderr + (stderr ? '\n' : '') + err.message });
    });
    child.on('close', (code) => finish({ ok: code === 0, code }));
  });
}

function runShellCommand(command, cwd) {
  return runProcess(process.env.ComSpec || 'cmd.exe', ['/c', command], { cwd, timeout: 300000 });
}

function runCloudflaredCommand(args, timeout) {
  return runProcess(resolveCloudflaredBinary(), args, { timeout: Number(timeout) || 120000 });
}

async function getCloudflaredVersion(binary) {
  if (!binary || binary === 'cloudflared') return null;
  const result = await runProcess(binary, ['--version'], { timeout: 10000 });
  if (!result.ok) return null;
  return ((result.stdout || '') + ' ' + (result.stderr || '')).trim().split(/\r?\n/)[0] || null;
}

async function cfApiRequest(method, accountId, apiToken, apiPath, body, asForm) {
  if (!accountId || !apiToken) {
    return { success: false, errors: [{ message: 'Missing Account ID or API token' }] };
  }
  const url = 'https://api.cloudflare.com/client/v4/' + String(apiPath || '').replace(/^\/+/, '');
  const headers = { Authorization: 'Bearer ' + apiToken };
  let payload;

  if (body !== undefined && body !== null) {
    if (asForm) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(body).toString();
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }

  try {
    const res = await fetch(url, { method, headers, body: payload });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { success: res.ok, result: text };
    }
    if (json.success === undefined) json.success = res.ok;
    if (!res.ok && json.success) json.success = false;
    if (!json.success && !json.errors) {
      json.errors = [{ message: res.statusText || ('HTTP ' + res.status) }];
    }
    return json;
  } catch (e) {
    return { success: false, errors: [{ message: e.message }], error: e.message };
  }
}

function readBundledWorker() {
  try {
    const source = fs.readFileSync(path.join(__dirname, 'worker.js'), 'utf-8');
    const hash = crypto.createHash('sha256').update(source).digest('hex');
    return { source, hash };
  } catch {
    return null;
  }
}

function getWorkerStatus(config = readCloudflareConfig()) {
  const bundled = readBundledWorker();
  const workerName = config.WorkerName || null;
  const workerHash = config.WorkerHash || null;
  const deployed = !!(workerName && workerHash);
  return {
    bundledAvailable: !!bundled,
    bundledHash: bundled ? bundled.hash : null,
    workerName,
    workerHash,
    hubHostname: config.HubHostname || config.Domain || null,
    deployed,
    updateAvailable: !!(deployed && bundled && workerHash !== bundled.hash),
  };
}

function normalizeHostname(value) {
  return String(value || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .toLowerCase();
}

async function findZoneForHostname(accountId, apiToken, hostname) {
  const parts = normalizeHostname(hostname).split('.').filter(Boolean);
  for (let i = 0; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join('.');
    const res = await cfApiRequest('GET', accountId, apiToken, 'zones?name=' + encodeURIComponent(candidate));
    if (res.success && Array.isArray(res.result) && res.result[0]) {
      return res.result[0];
    }
  }
  return null;
}

async function findWorkerRoute(accountId, apiToken, zoneId, hostname) {
  const res = await cfApiRequest('GET', accountId, apiToken, 'zones/' + zoneId + '/workers/routes');
  if (!res.success) {
    return {
      error: 'Could not read Worker routes.',
      details: res.errors,
      hint: 'Ensure the token has Zone / Workers Routes: Read.',
    };
  }
  const host = normalizeHostname(hostname);
  const route = (res.result || []).find((item) => {
    const pattern = String(item.pattern || '').toLowerCase().replace(/^https?:\/\//, '');
    return pattern === host || pattern === host + '/*' || pattern === host + '*';
  });
  return { route: route || null };
}

async function findWorkerDomain(accountId, apiToken, hostname) {
  const res = await cfApiRequest(
    'GET',
    accountId,
    apiToken,
    'accounts/' + accountId + '/workers/domains?hostname=' + encodeURIComponent(normalizeHostname(hostname))
  );
  if (!res.success) {
    return {
      error: 'Could not read Worker custom domains.',
      details: res.errors,
      hint: 'Ensure the token has Account / Workers Scripts: Edit.',
    };
  }
  const host = normalizeHostname(hostname);
  const domain = (res.result || []).find((item) => normalizeHostname(item.hostname) === host);
  return { domain: domain || null };
}

async function uploadWorkerScript(accountId, apiToken, scriptName, source, d1Id) {
  if (typeof FormData === 'undefined' || typeof Blob === 'undefined') {
    return { success: false, errors: [{ message: 'This Electron version does not support multipart uploads.' }] };
  }

  const metadata = {
    main_module: 'worker.js',
    compatibility_date: WORKER_COMPATIBILITY_DATE,
    bindings: [{ type: 'd1', name: 'DB', database_id: d1Id }],
  };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([source], { type: 'application/javascript+module' }), 'worker.js');

  try {
    const res = await fetch(
      'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/' + encodeURIComponent(scriptName),
      {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + apiToken },
        body: form,
      }
    );
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { success: res.ok, result: text };
    }
    if (json.success === undefined) json.success = res.ok;
    if (!res.ok && json.success) json.success = false;
    if (!json.success && !json.errors) {
      json.errors = [{ message: res.statusText || ('HTTP ' + res.status) }];
    }
    return json;
  } catch (e) {
    return { success: false, errors: [{ message: e.message }] };
  }
}

async function deployWorker(options = {}) {
  const config = readCloudflareConfig();
  const accountId = options.accountId || config.AccountId;
  const apiToken = options.apiToken || config.ApiToken;
  const d1Id = options.d1DatabaseId || config.D1DatabaseId;
  const hubHostname = normalizeHostname(options.hubHostname || config.HubHostname || config.Domain);
  const requestedWorkerName = String(options.workerName || config.WorkerName || DEFAULT_WORKER_NAME).trim();

  if (!accountId || !apiToken || !d1Id) {
    return { ok: false, error: 'Account ID, API token, and D1 database are required.' };
  }
  if (!hubHostname || !/^[a-z0-9.-]+$/.test(hubHostname)) {
    return { ok: false, error: 'A valid hub hostname is required.' };
  }

  const bundled = readBundledWorker();
  if (!bundled) {
    return { ok: false, error: 'The bundled worker.js was not found. Run "npm run build-worker" in development, or reinstall Whacky Hub.' };
  }

  const zone = await findZoneForHostname(accountId, apiToken, hubHostname);
  if (!zone) {
    return {
      ok: false,
      error: 'No Cloudflare zone in this account contains ' + hubHostname + '.',
      hint: 'Add the domain to Cloudflare and point its nameservers at Cloudflare first.',
    };
  }

  const routeResult = await findWorkerRoute(accountId, apiToken, zone.id, hubHostname);
  if (routeResult.error) {
    return { ok: false, error: routeResult.error, details: routeResult.details, hint: routeResult.hint };
  }

  const domainResult = await findWorkerDomain(accountId, apiToken, hubHostname);
  if (domainResult.error) {
    return { ok: false, error: domainResult.error, details: domainResult.details, hint: domainResult.hint };
  }

  const route = routeResult.route;
  const existingDomain = domainResult.domain;
  let scriptName = null;
  let mode = null;

  if (route && existingDomain && route.script && existingDomain.service && route.script !== existingDomain.service) {
    return {
      ok: false,
      error: hubHostname + ' is routed to different Workers (' + route.script + ' via route, ' + existingDomain.service + ' via custom domain). Resolve that conflict in Cloudflare first.',
    };
  }

  if (route) {
    if (!route.script) {
      return { ok: false, error: hubHostname + ' has a Worker route with no script. Remove it or point it at a Worker first.' };
    }
    scriptName = route.script;
    mode = 'existing-route';
  } else if (existingDomain) {
    if (!existingDomain.service) {
      return { ok: false, error: hubHostname + ' has a custom domain without a Worker service.' };
    }
    scriptName = existingDomain.service;
    mode = 'existing-custom-domain';
  } else {
    scriptName = requestedWorkerName || DEFAULT_WORKER_NAME;
    mode = 'custom-domain';
  }

  if (!/^[a-z0-9-]+$/.test(scriptName)) {
    return { ok: false, error: 'Invalid Worker script name: ' + scriptName };
  }

  const upload = await uploadWorkerScript(accountId, apiToken, scriptName, bundled.source, d1Id);
  if (!upload.success) {
    return {
      ok: false,
      error: 'Could not upload Worker "' + scriptName + '".',
      details: upload.errors,
      hint: 'Ensure the token has Account / Workers Scripts: Edit.',
    };
  }

  let domain = existingDomain;
  if (!route && !existingDomain) {
    const attach = await cfApiRequest('PUT', accountId, apiToken, 'accounts/' + accountId + '/workers/domains', {
      hostname: hubHostname,
      service: scriptName,
      enabled: true,
      zone_id: zone.id,
      zone_name: zone.name,
    });
    if (!attach.success) {
      return {
        ok: false,
        partial: true,
        scriptName,
        workerHash: bundled.hash,
        error: 'Worker "' + scriptName + '" was uploaded, but the custom domain could not be attached to ' + hubHostname + '.',
        details: attach.errors,
        hint: 'If this hostname already has conflicting DNS records, choose a subdomain such as play.' + zone.name + ' or remove the conflicting record.',
      };
    }
    domain = attach.result;
  }

  const saved = writeCloudflareConfig({
    HubHostname: hubHostname,
    WorkerName: scriptName,
    WorkerHash: bundled.hash,
    ZoneId: zone.id,
    ZoneName: zone.name,
  });
  if (!saved.ok) {
    return {
      ok: false,
      scriptName,
      workerHash: bundled.hash,
      error: 'Worker deployed, but saving cloudflare-config.json failed: ' + saved.error,
    };
  }

  return {
    ok: true,
    scriptName,
    mode,
    zoneId: zone.id,
    zoneName: zone.name,
    hubHostname,
    workerHash: bundled.hash,
    domainId: domain && domain.id ? domain.id : null,
  };
}

function normalizeName(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchesGameName(displayName, aliases) {
  const normalized = normalizeName(displayName);
  if (!normalized) return false;
  return aliases.some((alias) => {
    const candidate = normalizeName(alias);
    if (!candidate) return false;
    return candidate.length >= 6 ? normalized.startsWith(candidate) : normalized === candidate;
  });
}

function directoryFromCommand(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const quoted = text.match(/^"([^"]+)"/);
  const raw = quoted ? quoted[1] : text.split(/\s+\//)[0].trim();
  if (!raw) return '';
  try {
    return fs.statSync(raw).isDirectory() ? raw : path.dirname(raw);
  } catch {
    return path.extname(raw) ? path.dirname(raw) : raw;
  }
}

function directoryFromIcon(value) {
  const trimmed = String(value || '').trim().replace(/,.*$/, '').replace(/^"|"$/g, '');
  if (!trimmed) return '';
  try {
    return fs.statSync(trimmed).isDirectory() ? trimmed : path.dirname(trimmed);
  } catch {
    return path.extname(trimmed) ? path.dirname(trimmed) : trimmed;
  }
}

// Read Windows' installed-programs registry keys in one pass.
async function installedApps() {
  if (process.platform !== 'win32') return [];
  const script = String.raw`$paths = @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
);
$apps = foreach ($p in $paths) { Get-ItemProperty -Path $p -ErrorAction SilentlyContinue | Select-Object DisplayName, InstallLocation, DisplayIcon, UninstallString, QuietUninstallString };
$apps | ConvertTo-Json -Compress -Depth 3`;
  const result = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20000 });
  if (!result.ok) {
    console.log('[DETECT] Could not query installed apps:', (result.stderr || '').trim());
    return [];
  }
  const stdout = (result.stdout || '').trim();
  if (!stdout) return [];
  try {
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch (e) {
    console.log('[DETECT] Could not parse installed apps:', e.message);
    return [];
  }
}

function findInstalledGameExe(gameId, apps) {
  const gameInfo = GAME_ID_MAP[gameId];
  if (!gameInfo) return null;
  const aliases = GAME_DETECTION_ALIASES[gameId] || [];
  const dirs = [];
  apps.forEach((app) => {
    if (!app || !matchesGameName(app.DisplayName, aliases)) return;
    dirs.push(
      app.InstallLocation,
      directoryFromIcon(app.DisplayIcon),
      directoryFromCommand(app.UninstallString),
      directoryFromCommand(app.QuietUninstallString)
    );
  });

  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    const direct = path.join(dir, gameInfo.exeName);
    if (fs.existsSync(direct)) return direct;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const nested = path.join(dir, entry.name, gameInfo.exeName);
      if (fs.existsSync(nested)) return nested;
    }
  }
  return null;
}

async function detectInstalledGames(gameIds) {
  const apps = await installedApps();
  const detected = {};
  const ids = Array.isArray(gameIds) && gameIds.length ? gameIds : Object.keys(GAME_ID_MAP);
  ids.forEach((id) => {
    const exe = findInstalledGameExe(id, apps);
    if (exe) detected[id] = exe;
  });
  return detected;
}

function applyDetectedExe(gameId, exe) {
  if (!exe) return false;
  const entry = gameSettings[gameId];
  if (!entry) return false;
  entry.exePath = exe;
  if (!entry.modeExplicit) entry.mode = 'build';
  return true;
}

function defaultGameSettings() {
  const settings = {};
  Object.keys(GAME_ID_MAP).forEach((id) => {
    settings[id] = { mode: 'build', modeExplicit: false, codePath: '', exePath: '' };
  });
  return settings;
}

function normalizeGameSettings(raw) {
  const result = defaultGameSettings();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  Object.keys(result).forEach((id) => {
    const entry = raw[id];
    if (!entry || typeof entry !== 'object') return;
    result[id] = {
      mode: entry.mode === 'code' ? 'code' : 'build',
      modeExplicit: entry.modeExplicit === true,
      codePath: typeof entry.codePath === 'string' ? entry.codePath : '',
      exePath: typeof entry.exePath === 'string' ? entry.exePath : '',
    };
  });
  return result;
}

// Load game settings from the user data directory.
function loadConfig() {
  let saved = null;

  try {
    const userConfigPath = configFilePath();
    const sourcePath = fs.existsSync(userConfigPath)
      ? userConfigPath
      : (fs.existsSync(LEGACY_CONFIG_PATH) ? LEGACY_CONFIG_PATH : null);
    if (sourcePath) saved = JSON.parse(fs.readFileSync(sourcePath, 'utf-8'));
  } catch (e) {
    console.log('[LAUNCHER] Could not load game settings:', e.message);
  }

  gameSettings = normalizeGameSettings(saved && saved.games);
  const legacyPaths = (saved && saved.paths) || {};

  Object.keys(GAME_ID_MAP).forEach((id) => {
    const entry = gameSettings[id];
    const legacyPath = legacyPaths[id];
    if (legacyPath && !entry.codePath) entry.codePath = legacyPath;

    if (!entry.exePath && entry.codePath) {
      applyDetectedExe(id, findBuiltExe(entry.codePath, GAME_ID_MAP[id]));
    }

    if (!entry.modeExplicit) {
      if (entry.exePath) entry.mode = 'build';
      else if (entry.codePath) entry.mode = 'code';
      else entry.mode = 'build';
    }
  });

  // Persist the new schema (including any migration from the old paths map).
  saveConfig();
}

// Save config to the user data directory
function saveConfig() {
  try {
    fs.mkdirSync(configDir(), { recursive: true });
    fs.writeFileSync(configFilePath(), JSON.stringify({ games: gameSettings }, null, 2));
  } catch (e) {
    console.log('[LAUNCHER] Could not save game settings:', e.message);
  }
}

function importCloudflareConfig(sourcePath) {
  try {
    fs.mkdirSync(configDir(), { recursive: true });
    fs.copyFileSync(sourcePath, userCloudflareConfigPath());
    return { ok: true, path: userCloudflareConfigPath() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function findBuiltExe(gamePath, gameInfo) {
  const candidate = path.join(gamePath, gameInfo.exeName);
  return fs.existsSync(candidate) ? candidate : null;
}

function normalizeIconName(fileName) {
  return path.parse(fileName).name
    .toLowerCase()
    .replace(/\blogo\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function imageMimeType(filePath, buffer) {
  const knownTypes = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    '.svg': 'image/svg+xml',
    '.avif': 'image/avif',
  };
  const ext = path.extname(filePath).toLowerCase();
  if (knownTypes[ext]) return knownTypes[ext];

  // Fall back to sniffing the bytes so a renamed/unknown extension still works.
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg';
  if (buffer.subarray(0, 4).toString('ascii').toUpperCase() === 'GIF8') return 'image/gif';
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.subarray(0, 4).toString('hex') === '00000100') return 'image/x-icon';
  if (/^\s*<svg[\s>]/i.test(buffer.subarray(0, 256).toString('utf-8'))) return 'image/svg+xml';
  return null;
}

// Resolve one icon per game from /Icons. Files are matched by game name (any
// extension / dimensions); the most recently modified match wins so dropping
// in a replacement file is enough to swap an icon.
function resolveGameIcons() {
  const result = {};
  let entries = [];
  try {
    entries = fs.readdirSync(ICONS_DIR, { withFileTypes: true });
  } catch (e) {
    console.log('[LAUNCHER] Could not read Icons folder:', e.message);
    return result;
  }

  const candidates = entries
    .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => {
      const fullPath = path.join(ICONS_DIR, entry.name);
      let mtime = 0;
      try { mtime = fs.statSync(fullPath).mtimeMs; } catch (e) { /* ignore */ }
      return { name: entry.name, fullPath, mtime, normalized: normalizeIconName(entry.name) };
    });

  Object.keys(GAME_ICON_ALIASES).forEach((gameId) => {
    const aliases = GAME_ICON_ALIASES[gameId];
    const matches = candidates
      .filter((candidate) => aliases.some((alias) =>
        candidate.normalized === alias ||
        candidate.normalized.startsWith(alias) ||
        candidate.normalized.endsWith(alias)))
      .sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));

    const chosen = matches[0];
    if (!chosen) return;
    try {
      const buffer = fs.readFileSync(chosen.fullPath);
      const mime = imageMimeType(chosen.fullPath, buffer);
      if (!mime) return;
      result[gameId] = `data:${mime};base64,${buffer.toString('base64')}`;
    } catch (e) {
      console.warn(`[LAUNCHER] Could not read icon ${chosen.name}:`, e.message);
    }
  });

  return result;
}

function killProcessTree(proc) {
  if (!proc || proc.killed) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
    } else {
      proc.kill('SIGTERM');
    }
  } catch (e) {
    console.error('[LAUNCHER] Failed to kill process:', e.message);
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const done = (free) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(free);
    };
    socket.once('connect', () => done(false));
    socket.once('error', () => done(true));
    socket.setTimeout(500, () => done(true));
  });
}

async function waitForPortsFree(ports, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const results = await Promise.all(ports.map(isPortFree));
    if (results.every(Boolean)) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

function killPid(pid) {
  if (!pid || pid === process.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch (e) {
    console.warn(`[SHUTDOWN] Could not kill PID ${pid}:`, e.message);
  }
}

// Map each hub port to the PIDs listening on it. netstat is the only extra
// process used here; if it is unavailable we still fall back to a user prompt.
async function getPortListeners(ports) {
  const listeners = {};
  if (process.platform !== 'win32' || !ports.length) return listeners;
  try {
    const result = await runProcess('netstat', ['-ano', '-p', 'tcp'], { timeout: 10000 });
    for (const line of (result.stdout || '').split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts[0] !== 'TCP' || parts[3] !== 'LISTENING') continue;
      const separator = parts[1].lastIndexOf(':');
      if (separator < 0) continue;
      const port = Number(parts[1].slice(separator + 1));
      const pid = Number(parts[4]);
      if (!ports.includes(port) || !Number.isInteger(pid) || pid <= 0) continue;
      if (!listeners[port]) listeners[port] = [];
      if (!listeners[port].includes(pid)) listeners[port].push(pid);
    }
  } catch (e) {
    console.warn('[SHUTDOWN] Could not inspect listening ports:', e.message);
  }
  return listeners;
}

// Only clean up processes that descended from processes the hub itself started.
// An unrelated program holding one of these ports must never be killed silently.
async function hubOwnedPids(rootPids, candidatePids) {
  if (process.platform !== 'win32' || !rootPids.length || !candidatePids.length) return [];
  const script = String.raw`$parents = @{}
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object { $parents[[int]$_.ProcessId] = [int]$_.ParentProcessId }
$roots = @(${rootPids.join(',')})
$candidates = @(${candidatePids.join(',')})
$owned = @()
foreach ($candidatePid in $candidates) {
  $current = [int]$candidatePid
  $seen = @{}
  while ($current -and -not $seen.ContainsKey($current)) {
    $seen[$current] = $true
    if ($roots -contains $current) { $owned += [int]$candidatePid; break }
    if (-not $parents.ContainsKey($current)) { break }
    $current = [int]$parents[$current]
  }
}
$owned | ConvertTo-Json -Compress`;
  const result = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 });
  if (!result.ok) return [];
  try {
    const parsed = JSON.parse((result.stdout || '').trim() || '[]');
    const values = Array.isArray(parsed) ? parsed : [parsed];
    return values.map(Number).filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch (e) {
    console.warn('[SHUTDOWN] Could not identify hub-owned processes:', e.message);
    return [];
  }
}

async function getBlockedHubPorts(timeoutMs = 5000) {
  const started = Date.now();
  let blocked = [];
  while (Date.now() - started < timeoutMs) {
    const results = await Promise.all(HUB_PORTS.map(async (port) => ({ port, free: await isPortFree(port) })));
    blocked = results.filter((result) => !result.free).map((result) => result.port);
    if (!blocked.length) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return blocked;
}

async function doShutdown({ allowPrompt = true } = {}) {
  const rootPids = [
    ...Object.values(gameProcesses).filter(Boolean).map((proc) => proc.pid),
    tunnelDaemon && tunnelDaemon.pid,
  ].filter((pid) => Number.isInteger(pid) && pid > 0);

  // Snapshot listeners and parentage before killing anything: once a parent is
  // gone we can no longer tell which leftover children belong to the hub.
  const listenersBefore = await getPortListeners(HUB_PORTS);
  const candidatePids = [...new Set(Object.values(listenersBefore).flat())];
  const ownedPids = await hubOwnedPids(rootPids, candidatePids);

  console.log('[SHUTDOWN] Stopping games and tunnel daemon...');
  await stopAllGames();
  await stopTunnelDaemon();

  let blocked = await getBlockedHubPorts();
  if (blocked.length && ownedPids.length) {
    const leftover = [...new Set(Object.values(await getPortListeners(blocked)).flat())];
    const toKill = ownedPids.filter((pid) => leftover.includes(pid));
    if (toKill.length) {
      console.log('[SHUTDOWN] Cleaning up leftover hub processes:', toKill.join(', '));
      toKill.forEach(killPid);
      blocked = await getBlockedHubPorts();
    }
  }

  if (!blocked.length) {
    console.log('[SHUTDOWN] All hub ports are free');
    return { ok: true, portsFree: true, blockedPorts: [] };
  }

  console.warn('[SHUTDOWN] Ports still in use:', blocked.join(', '));
  if (!allowPrompt) {
    return { ok: false, portsFree: false, blockedPorts: blocked };
  }

  const listenersAfter = await getPortListeners(blocked);
  const detail = blocked.map((port) => {
    const pids = listenersAfter[port] || [];
    return `Port ${port}${pids.length ? ` (PID ${pids.join(', ')})` : ''}`;
  }).join('\n');

  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: 'Whacky Hub ports still in use',
    message: 'Some hub ports could not be freed.',
    detail: `${detail}\n\nClose those programs manually, or quit Whacky Hub anyway.`,
    buttons: ['Quit anyway', 'Keep hub open'],
    defaultId: 1,
    cancelId: 1,
  });
  if (response === 1) {
    startTunnelDaemon();
    return { ok: false, cancelled: true, portsFree: false, blockedPorts: blocked };
  }
  return { ok: true, portsFree: false, blockedPorts: blocked };
}

function performShutdown(options) {
  if (!shutdownInProgress) {
    shutdownInProgress = doShutdown(options).finally(() => { shutdownInProgress = null; });
  }
  return shutdownInProgress;
}

function requestQuit() {
  if (quitting) return;
  quitting = true;
  app.quit();
}

// Start tunnel daemon
function startTunnelDaemon() {
  if (tunnelDaemon) {
    console.log('[LAUNCHER] Tunnel daemon already running');
    return;
  }

  if (!fs.existsSync(cloudflareConfigPath())) {
    console.log('[LAUNCHER] Missing cloudflare-config.json; tunnel daemon not started');
    return;
  }

  const daemonPath = resolveDaemonPath();
  if (!daemonPath) {
    console.error('[LAUNCHER] tunnel-manager.js not found');
    return;
  }

  console.log('[LAUNCHER] Starting tunnel daemon...');
  console.log('[LAUNCHER] TUNNEL_DAEMON_PATH:', daemonPath);
  console.log('[LAUNCHER] CONFIG_PATH:', cloudflareConfigPath());

  // Run the daemon with Electron's bundled Node (no separate Node install needed)
  tunnelDaemon = spawn(process.execPath, [daemonPath], {
    cwd: path.dirname(daemonPath),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      WHACKY_HUB_USER_DATA: configDir(),
      CF_CONFIG_PATH: cloudflareConfigPath(),
    },
  });

  if (!tunnelDaemon.stdout || !tunnelDaemon.stderr) {
    console.error('[LAUNCHER] Tunnel daemon failed to spawn - no stdio streams');
    tunnelDaemon = null;
    return;
  }

  tunnelDaemon.stdout.on('data', (data) => {
    process.stdout.write(`[TUNNEL-DAEMON] ${data}`);
  });

  tunnelDaemon.stderr.on('data', (data) => {
    process.stderr.write(`[TUNNEL-DAEMON] ${data}`);
  });

  tunnelDaemon.on('error', (error) => {
    console.error('[LAUNCHER] Tunnel daemon spawn error:', error.message);
  });

  tunnelDaemon.on('exit', (code, signal) => {
    console.log('[LAUNCHER] Tunnel daemon exited with code:', code, 'signal:', signal);
    tunnelDaemon = null;
  });
}

// Stop tunnel daemon
function stopTunnelDaemon() {
  return new Promise((resolve) => {
    if (!tunnelDaemon) {
      resolve();
      return;
    }
    const child = tunnelDaemon;
    tunnelDaemon = null;
    clearActiveGameOnDaemon().finally(() => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      child.once('exit', finish);
      killProcessTree(child);
      setTimeout(finish, 2000);
    });
  });
}

function showTunnelSetupWindow() {
  return new Promise((resolve) => {
    if (tunnelSetupWindow && !tunnelSetupWindow.isDestroyed()) {
      tunnelSetupWindow.focus();
      resolve({ ok: false, alreadyOpen: true });
      return;
    }

    pendingTunnelSetup = resolve;
    tunnelSetupWindow = new BrowserWindow({
      width: 780,
      height: 780,
      minWidth: 640,
      minHeight: 520,
      resizable: true,
      title: 'Whacky Hub - Tunnel Setup',
      parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    tunnelSetupWindow.loadFile(path.join(__dirname, 'tunnel-setup.html'));
    tunnelSetupWindow.on('closed', () => {
      tunnelSetupWindow = null;
      if (pendingTunnelSetup) {
        const resolvePending = pendingTunnelSetup;
        pendingTunnelSetup = null;
        resolvePending({ ok: false, canceled: true });
      }
    });
  });
}

// Check if tunnel daemon is running
function checkTunnelDaemon() {
  return new Promise((resolve) => {
    const req = http.get(`${TUNNEL_DAEMON_URL}/status`, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => {
      resolve(false);
    });
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

// Get tunnel daemon status
async function getTunnelStatus() {
  return new Promise((resolve) => {
    const req = http.get(`${TUNNEL_DAEMON_URL}/status`, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => {
      resolve(null);
    });
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(null);
    });
  });
}

// Clear the active game via the tunnel daemon
async function clearActiveGameOnDaemon() {
  return new Promise((resolve) => {
    const data = '{}';
    const req = http.request({
      hostname: '127.0.0.1',
      port: TUNNEL_DAEMON_PORT,
      path: '/clear-active-game',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
    }, (res) => {
      res.resume();
      res.on('end', resolve);
    });
    req.on('error', () => resolve());
    req.setTimeout(3000, () => {
      req.destroy();
      resolve();
    });
    req.write(data);
    req.end();
  });
}

function waitForGameActive(gameId, child, timeoutMs = 90000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = async () => {
      if (child && child.exitCode !== null) {
        resolve({ ok: false, error: `Game ${gameId} exited during startup (code ${child.exitCode})` });
        return;
      }
      const status = await getTunnelStatus();
      if (status && status.activeGame === gameId) {
        resolve({ ok: true, status });
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        resolve({ ok: false, error: status?.lastError || `Timed out waiting for ${gameId} to activate` });
        return;
      }
      setTimeout(check, 1000);
    };
    check();
  });
}

// Shared check: is a game launchable right now? Used both for tile status
// and by startGame so the UI never disagrees with the launcher.
function validateGameSettings(gameId) {
  const gameInfo = GAME_ID_MAP[gameId];
  if (!gameInfo) return { ready: false, reason: 'Unknown game' };
  const settings = gameSettings[gameId] || { mode: 'build', codePath: '', exePath: '' };

  if (settings.mode === 'build') {
    if (!settings.exePath) return { ready: false, reason: 'No build .exe path configured (use the ⚙ button on the tile)' };
    if (!fs.existsSync(settings.exePath)) return { ready: false, reason: `Build .exe not found: ${settings.exePath}` };
    return { ready: true, mode: 'build' };
  }

  if (!settings.codePath) return { ready: false, reason: 'No code folder configured (use the ⚙ button on the tile)' };
  if (!fs.existsSync(settings.codePath)) return { ready: false, reason: `Code folder not found: ${settings.codePath}` };

  const packageJsonPath = path.join(settings.codePath, 'package.json');
  try {
    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
    if (!pkg.scripts || !pkg.scripts['electron:dev']) {
      return { ready: false, reason: `No "electron:dev" script in ${packageJsonPath}` };
    }
  } catch (e) {
    return { ready: false, reason: `No readable package.json in ${settings.codePath}` };
  }
  return { ready: true, mode: 'code' };
}

function getGamesReadiness() {
  const result = {};
  Object.keys(GAME_ID_MAP).forEach((id) => {
    result[id] = validateGameSettings(id);
  });
  return result;
}

// Start a game using its own configured mode and paths.
async function startGame(gameId) {
  const gameInfo = GAME_ID_MAP[gameId];
  if (!gameInfo) {
    return { ok: false, error: `Unknown game: ${gameId}` };
  }

  const validation = validateGameSettings(gameId);
  if (!validation.ready) {
    return { ok: false, error: `${gameInfo.name}: ${validation.reason}` };
  }

  const settings = gameSettings[gameId];
  let command;
  let launchArgs;
  let cwd;
  let launchMode;

  if (settings.mode === 'build') {
    command = settings.exePath;
    launchArgs = gameInfo.buildArgs;
    cwd = path.dirname(settings.exePath);
    launchMode = 'build';
  } else {
    command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    launchArgs = ['run', 'electron:dev'];
    cwd = settings.codePath;
    launchMode = 'code';
  }

  await stopAllGames();

  const portsFree = await waitForPortsFree([gameInfo.port, gameInfo.hostPort]);
  if (!portsFree) {
    return { ok: false, error: `Ports ${gameInfo.port}/${gameInfo.hostPort} are still in use` };
  }

  console.log(`[LAUNCHER] Starting ${gameId} (${launchMode}) from ${cwd}`);
  console.log(`[LAUNCHER] Command: ${command} ${launchArgs.join(' ')}`);

  const gameProcess = spawn(command, launchArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd,
    windowsHide: false,
    shell: settings.mode === 'code',
    env: {
      ...process.env,
      TUNNEL_DAEMON_URL: TUNNEL_DAEMON_URL,
      GAME_ID: gameId,
    },
  });
  console.log(`[LAUNCHER] Spawned process, pid: ${gameProcess.pid}`);

  gameProcess.stdout.on('data', (data) => {
    process.stdout.write(`[${gameId.toUpperCase()}] ${data}`);
  });

  gameProcess.stderr.on('data', (data) => {
    process.stderr.write(`[${gameId.toUpperCase()}] ${data}`);
  });

  gameProcess.on('error', (error) => {
    console.error(`[LAUNCHER] Game ${gameId} spawn error:`, error.message);
  });

  gameProcess.on('exit', (code) => {
    console.log(`[LAUNCHER] Game ${gameId} exited with code:`, code);
    if (gameProcesses[gameId] === gameProcess) {
      gameProcesses[gameId] = null;
      clearActiveGameOnDaemon();
    }
  });

  gameProcesses[gameId] = gameProcess;

  const active = await waitForGameActive(gameId, gameProcess);
  if (!active.ok) {
    console.error(`[LAUNCHER] ${gameId} did not activate:`, active.error);
    if (gameProcesses[gameId] === gameProcess) {
      gameProcesses[gameId] = null;
    }
    killProcessTree(gameProcess);
    await clearActiveGameOnDaemon();
    return { ok: false, gameId, error: active.error };
  }

  return { ok: true, gameId, tunnelUrl: active.status?.tunnelUrl, status: active.status };
}

// Stop all games
async function stopAllGames() {
  Object.keys(gameProcesses).forEach((key) => {
    if (gameProcesses[key]) {
      const proc = gameProcesses[key];
      gameProcesses[key] = null;
      killProcessTree(proc);
    }
  });
  await clearActiveGameOnDaemon();
}

// IPC handlers
ipcMain.handle('get-game-settings', () => {
  return gameSettings;
});

ipcMain.handle('get-games-readiness', () => {
  return getGamesReadiness();
});

ipcMain.handle('set-game-setting', (event, gameId, settings) => {
  if (!GAME_ID_MAP[gameId] || !settings || typeof settings !== 'object') {
    return { ok: false, error: 'Invalid game settings' };
  }
  const current = gameSettings[gameId] || { mode: 'build', modeExplicit: false, codePath: '', exePath: '' };
  gameSettings[gameId] = {
    mode: settings.mode === 'code' ? 'code' : 'build',
    modeExplicit: true,
    codePath: typeof settings.codePath === 'string' ? settings.codePath.trim() : (current.codePath || ''),
    exePath: typeof settings.exePath === 'string' ? settings.exePath.trim() : (current.exePath || ''),
  };
  saveConfig();
  return { ok: true, settings: gameSettings[gameId] };
});

ipcMain.handle('auto-detect-game-paths', async () => {
  const detected = await detectInstalledGames();
  Object.keys(detected).forEach((id) => applyDetectedExe(id, detected[id]));
  saveConfig();
  return { settings: gameSettings, detected };
});

ipcMain.handle('auto-detect-game-setting', async (event, gameId) => {
  const gameInfo = GAME_ID_MAP[gameId];
  if (!gameInfo) return { ok: false, error: 'Unknown game' };
  const detected = await detectInstalledGames([gameId]);
  const exe = detected[gameId];
  if (!exe) {
    return { ok: false, error: `No installed ${gameInfo.name} build was found in Windows installed programs.` };
  }
  applyDetectedExe(gameId, exe);
  saveConfig();
  return { ok: true, settings: gameSettings[gameId], exePath: exe };
});

ipcMain.handle('get-game-icons', () => {
  return resolveGameIcons();
});

ipcMain.handle('refresh-game-icons', () => {
  return resolveGameIcons();
});

ipcMain.handle('get-config-status', (event) => {
  const configMissing = !fs.existsSync(cloudflareConfigPath());
  const config = readCloudflareConfig();
  const binary = resolveCloudflaredBinary();
  const worker = getWorkerStatus(config);
  return {
    configPath: cloudflareConfigPath(),
    configDir: configDir(),
    configMissing,
    cloudflaredFound: binary !== 'cloudflared',
    cloudflaredPath: binary !== 'cloudflared' ? binary : null,
    domain: config.Domain || null,
    hubHostname: worker.hubHostname,
    tunnelName: config.TunnelName || null,
    tunnelHostname: config.TunnelHostname || (config.Domain ? 'tunnel.' + config.Domain : null),
    tunnelUuid: config.TunnelUUID || null,
    d1Configured: !!(config.AccountId && config.ApiToken && config.D1DatabaseId),
    workerName: worker.workerName,
    workerHash: worker.workerHash,
    workerDeployed: worker.deployed,
    workerUpdateAvailable: worker.updateAvailable,
    bundledWorkerAvailable: worker.bundledAvailable,
    zoneName: config.ZoneName || null,
  };
});

ipcMain.handle('get-app-version', () => app.getVersion());

ipcMain.handle('get-update-state', () => {
  const prefs = readUpdateSettings();
  return {
    version: app.getVersion(),
    skippedVersion: prefs.skippedVersion,
    lastCheckAt: prefs.lastCheckAt,
  };
});

ipcMain.handle('check-for-updates', async () => await runUpdateCheck({ manual: true }));

ipcMain.handle('clear-skipped-version', () => {
  const prefs = readUpdateSettings();
  prefs.skippedVersion = null;
  return writeUpdateSettings(prefs);
});

ipcMain.handle('import-cloudflare-config', async (event) => {
  const result = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || null, {
    title: 'Select cloudflare-config.json',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { ok: false, canceled: true };
  }
  const imported = importCloudflareConfig(result.filePaths[0]);
  if (imported.ok) {
    await stopTunnelDaemon();
    startTunnelDaemon();
  }
  return imported;
});

ipcMain.handle('open-config-folder', async (event) => {
  fs.mkdirSync(configDir(), { recursive: true });
  const error = await shell.openPath(configDir());
  return error ? { ok: false, error } : { ok: true };
});

ipcMain.handle('get-tunnel-status', (event) => {
  return getTunnelStatus();
});

// Tunnel setup wizard
ipcMain.handle('open-tunnel-setup', () => showTunnelSetupWindow());

ipcMain.handle('get-tunnel-setup-context', async () => {
  const binary = resolveCloudflaredBinary();
  const found = binary !== 'cloudflared';
  const certPath = path.join(os.homedir(), '.cloudflared', 'cert.pem');
  const config = readCloudflareConfig();
  return {
    configPath: cloudflareConfigPath(),
    configDir: configDir(),
    configExists: fs.existsSync(cloudflareConfigPath()),
    config,
    worker: getWorkerStatus(config),
    homeDir: os.homedir(),
    certPath,
    certExists: fs.existsSync(certPath),
    cloudflared: {
      found,
      path: found ? binary : null,
      version: found ? await getCloudflaredVersion(binary) : null,
    },
    daemonRunning: await checkTunnelDaemon(),
  };
});

ipcMain.handle('run-shell-command', async (event, command, cwd) => {
  if (typeof command !== 'string' || !command.trim()) {
    return { ok: false, stdout: '', stderr: 'Empty command' };
  }
  return runShellCommand(command, cwd);
});

ipcMain.handle('run-cloudflared-command', async (event, args, timeout) => {
  if (!Array.isArray(args)) {
    return { ok: false, stdout: '', stderr: 'Arguments must be an array' };
  }
  return runCloudflaredCommand(args.map(String), timeout);
});

ipcMain.handle('check-file-exists', (event, filePath) => {
  try {
    return { exists: fs.existsSync(String(filePath)) };
  } catch {
    return { exists: false };
  }
});

ipcMain.handle('get-home-path', () => os.homedir());

ipcMain.handle('open-external', (event, url) => {
  const target = String(url || '');
  if (!/^https?:\/\//i.test(target)) return { ok: false, error: 'Invalid URL' };
  return shell.openExternal(target);
});

ipcMain.handle('save-cloudflare-config', (event, config) => {
  return writeCloudflareConfig(config);
});

ipcMain.handle('deploy-worker', async (event, options) => {
  try {
    return await deployWorker(options && typeof options === 'object' ? options : {});
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('restart-tunnel-daemon', async () => {
  await stopTunnelDaemon();
  await new Promise((resolve) => setTimeout(resolve, 400));
  startTunnelDaemon();

  const started = Date.now();
  while (Date.now() - started < 15000) {
    if (await checkTunnelDaemon()) {
      return { running: true, status: await getTunnelStatus() };
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return { running: false, error: 'Tunnel daemon did not become reachable' };
});

ipcMain.handle('cf-api-get', (event, accountId, apiToken, apiPath) => {
  return cfApiRequest('GET', accountId, apiToken, apiPath);
});

ipcMain.handle('cf-api-post', (event, accountId, apiToken, apiPath, body) => {
  return cfApiRequest('POST', accountId, apiToken, apiPath, body);
});

ipcMain.handle('cf-api-put-form', (event, accountId, apiToken, apiPath, body) => {
  return cfApiRequest('PUT', accountId, apiToken, apiPath, body, true);
});

ipcMain.handle('cf-api-delete', (event, accountId, apiToken, apiPath) => {
  return cfApiRequest('DELETE', accountId, apiToken, apiPath);
});

ipcMain.handle('finish-tunnel-setup', (event, data) => {
  const payload = data && typeof data === 'object' ? data : {};
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('tunnel-setup-complete', payload);
  }
  if (pendingTunnelSetup) {
    const resolvePending = pendingTunnelSetup;
    pendingTunnelSetup = null;
    resolvePending({ ok: true, ...payload });
  }
  return { ok: true };
});

ipcMain.handle('start-game', async (event, gameId) => {
  console.log(`[IPC] start-game called for: ${gameId}`);
  console.log(`[IPC] settings[${gameId}]:`, gameSettings[gameId]);
  try {
    const result = await startGame(gameId);
    console.log(`[IPC] start-game result:`, result);
    return result;
  } catch (e) {
    console.error(`[IPC] start-game error:`, e);
    throw e;
  }
});

ipcMain.handle('stop-game', async (event, gameId) => {
  const proc = gameProcesses[gameId];
  if (proc) {
    gameProcesses[gameId] = null;
    killProcessTree(proc);
  }
  await clearActiveGameOnDaemon();
  return { ok: true };
});

ipcMain.handle('stop-all-games', async (event) => {
  await stopAllGames();
  return { ok: true };
});

ipcMain.handle('shutdown-hub', async () => {
  const result = await performShutdown({ allowPrompt: true });
  if (!result.cancelled) requestQuit();
  return result;
});

// Create window
function createWindow() {
  mainWindow = new BrowserWindow({
    icon: resolveIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  mainWindow.maximize();
  mainWindow.loadFile('index.html');
}

// Add show-open-dialog handler after window is created
ipcMain.handle('show-open-dialog', (event, options) => {
  const focusedWindow = BrowserWindow.getFocusedWindow();
  return dialog.showOpenDialog(focusedWindow || null, options);
});

// Auto-update
let updateCheckInProgress = false;
let updateDownloadInProgress = false;
let updateIsAvailable = false;

function configureAutoUpdater() {
  autoUpdater.autoDownload = false;
  if (!app.isPackaged && process.env.WHACKY_HUB_TEST_UPDATES === '1' && fs.existsSync(path.join(__dirname, 'dev-app-update.yml'))) {
    autoUpdater.forceDevUpdateConfig = true;
  }
  autoUpdater.on('error', (error) => {
    console.error('[UPDATE]', error && error.message ? error.message : error);
  });
  autoUpdater.on('update-downloaded', async (info) => {
    updateDownloadInProgress = false;
    const { response } = await dialog.showMessageBox({
      type: 'info',
      title: 'Whacky Hub update ready',
      message: `Version ${info.version} is ready to install.`,
      detail: 'Whacky Hub must restart to finish installing the update.',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) autoUpdater.quitAndInstall(false, true);
  });
}

function decodeReleaseNoteEntities(text) {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0?39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, decimal) => {
      const code = Number(decimal);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&');
}

function releaseNoteToPlainText(value) {
  if (typeof value !== 'string' || !value) return '';

  // GitHub's release feed supplies HTML (e.g. <p>, <br>, <li>). Strip tags
  // before decoding entities so any literal angle brackets in the text survive.
  const withoutTags = value
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|ul|ol|blockquote|tr|table)>/gi, '\n')
    .replace(/<[^>]*>/g, '');

  return decodeReleaseNoteEntities(withoutTags)
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function releaseNotesText(info) {
  const notes = info && info.releaseNotes;
  if (Array.isArray(notes)) {
    return notes
      .map((item) => releaseNoteToPlainText(item && item.note))
      .filter(Boolean)
      .join('\n');
  }
  return releaseNoteToPlainText(notes);
}

async function downloadUpdate(info) {
  // Only download after a check that actually found a newer version. Otherwise
  // electron-updater has no cached update info and throws "Please check update first".
  if (!updateIsAvailable || updateDownloadInProgress) return;
  updateDownloadInProgress = true;
  try {
    await autoUpdater.downloadUpdate();
  } catch (e) {
    updateDownloadInProgress = false;
    await dialog.showMessageBox({
      type: 'error',
      title: 'Whacky Hub update',
      message: 'Could not download the update.',
      detail: e.message || String(e),
    });
  }
}

async function showUpdateDialog(info, options = {}) {
  const manual = !!options.manual;
  const version = String(info.version || '');
  const prefs = readUpdateSettings();
  const wasSkipped = prefs.skippedVersion === version;
  const buttons = manual && wasSkipped
    ? ['Install now', 'Close']
    : ['Update now', 'Ignore this version', 'Not now'];
  const notes = releaseNotesText(info);
  const detail = [
    wasSkipped ? 'You previously chose to skip this version.' : 'A newer version of Whacky Hub is available.',
    '',
    notes || 'Open the GitHub release page for details.',
  ].join('\n');

  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'Whacky Hub update',
    message: `Version ${version} is available.`,
    detail,
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
  });

  if (response !== 0) {
    if (!manual && response === 1) {
      prefs.skippedVersion = version;
      writeUpdateSettings(prefs);
    }
    return { installed: false, ignored: !manual && response === 1 };
  }

  await downloadUpdate(info);
  return { installed: true, ignored: false };
}

async function runUpdateCheck(options = {}) {
  const manual = !!options.manual;
  if (!app.isPackaged && !autoUpdater.forceDevUpdateConfig) {
    return { ok: false, error: 'Update checks are only available in packaged builds.' };
  }
  if (updateCheckInProgress || updateDownloadInProgress) {
    return { ok: false, busy: true, error: 'An update check is already in progress.' };
  }

  updateCheckInProgress = true;
  updateIsAvailable = false;
  const prefs = readUpdateSettings();
  prefs.lastCheckAt = new Date().toISOString();
  writeUpdateSettings(prefs);

  try {
    const result = await autoUpdater.checkForUpdates();
    const info = result && result.updateInfo;

    // checkForUpdates() returns updateInfo even when the installed version is
    // already current. Only isUpdateAvailable means there is a newer release.
    updateIsAvailable = !!(result && result.isUpdateAvailable) && !!info && !!info.version;
    if (!updateIsAvailable) return { ok: true, available: false };

    if (!manual && prefs.skippedVersion === info.version) {
      return { ok: true, available: true, version: info.version, skipped: true };
    }

    const choice = await showUpdateDialog(info, { manual });
    return { ok: true, available: true, version: info.version, ...choice };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  } finally {
    updateCheckInProgress = false;
  }
}

// App lifecycle
async function ensureHostSetup() {
  if (fs.existsSync(cloudflareConfigPath())) return;

  const detail = [
    'Whacky Hub needs Cloudflare credentials to publish tunnels.',
    '',
    'Run the setup assistant to create/reuse the shared tunnel and D1 database,',
    'or import an existing cloudflare-config.json.',
    '',
    `Config folder: ${configDir()}`,
  ].join('\n');

  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'Whacky Hub Setup',
    message: 'Cloudflare config not found',
    detail,
    buttons: ['Set Up Tunnel', 'Import Config...', 'Open Folder', 'Continue'],
    defaultId: 0,
    cancelId: 3,
  });

  if (response === 0) {
    await showTunnelSetupWindow();
  } else if (response === 1) {
    const result = await dialog.showOpenDialog({
      title: 'Select cloudflare-config.json',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      importCloudflareConfig(result.filePaths[0]);
    }
  } else if (response === 2) {
    fs.mkdirSync(configDir(), { recursive: true });
    await shell.openPath(configDir());
  }
}

app.whenReady().then(async () => {
  console.log('[LAUNCHER] User data:', configDir());
  configureAutoUpdater();
  loadConfig();
  await ensureHostSetup();
  startTunnelDaemon();

  const started = Date.now();
  const checkReady = async () => {
    const ready = await checkTunnelDaemon();
    if (ready || Date.now() - started > 15000) {
      createWindow();
      startupComplete = true;
      setTimeout(() => { runUpdateCheck({ manual: false }); }, 2000);
      return;
    }
    setTimeout(checkReady, 300);
  };
  setTimeout(checkReady, 300);
});

app.on('window-all-closed', () => {
  if (!startupComplete) return;
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  performShutdown({ allowPrompt: false })
    .catch((e) => console.error('[SHUTDOWN] Cleanup failed:', e))
    .then(() => requestQuit());
});
