'use strict';

// Downloads cloudflared.exe into vendor/ so electron-builder bundles it.
// The existing binary is replaced unless its SHA-256 matches the latest release.
// Set SKIP_CLOUDFLARED=1 to build without it, or --force to redownload anyway.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');

const RELEASE_API = 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest';
const ASSET_NAME = 'cloudflared-windows-amd64.exe';
const target = path.join(__dirname, '..', 'vendor', 'cloudflared.exe');
const temp = target + '.download';
const force = process.argv.includes('--force') || process.env.FORCE_CLOUDFLARED === '1';

const headers = {
  'User-Agent': 'whacky-hub-build',
  Accept: 'application/vnd.github+json',
};

const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
if (token) headers.Authorization = `Bearer ${token}`;

function failSoft(error) {
  console.error('[cloudflared] ' + (error && error.message ? error.message : String(error)) + ' - building without it.');
  try { fs.unlinkSync(temp); } catch {}
  process.exit(0);
}

function requestJson(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        res.resume();
        resolve(requestJson(res.headers.location, redirects + 1));
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`GitHub API returned HTTP ${res.statusCode}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error('Could not parse GitHub API response: ' + e.message));
        }
      });
    }).on('error', reject);
  });
}

function downloadFile(url, destination, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      reject(new Error('Too many redirects'));
      return;
    }
    https.get(url, { headers }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        res.resume();
        resolve(downloadFile(res.headers.location, destination, redirects + 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Download failed with HTTP ${res.statusCode}`));
        return;
      }

      const out = fs.createWriteStream(destination);
      res.pipe(out);
      out.on('error', reject);
      out.on('finish', () => out.close(() => resolve()));
      res.on('error', reject);
    }).on('error', reject);
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(file);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('error', reject);
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

async function main() {
  if (process.env.SKIP_CLOUDFLARED === '1') {
    console.log('[cloudflared] SKIP_CLOUDFLARED=1, skipping download');
    return;
  }

  const release = await requestJson(RELEASE_API);
  const asset = (release.assets || []).find((item) => item.name === ASSET_NAME);
  if (!asset || !asset.browser_download_url) {
    throw new Error(`No ${ASSET_NAME} asset found in ${release.tag_name || 'latest release'}`);
  }

  const expectedHash = String(asset.digest || '').replace(/^sha256:/i, '').toLowerCase();
  if (!force && fs.existsSync(target)) {
    const actualHash = await sha256File(target);
    if (expectedHash && actualHash === expectedHash) {
      console.log('[cloudflared] Using existing', release.tag_name, target);
      return;
    }
    console.log('[cloudflared] Existing binary does not match', release.tag_name + ', updating...');
  }

  fs.mkdirSync(path.dirname(target), { recursive: true });
  try { fs.unlinkSync(temp); } catch {}
  console.log('[cloudflared] Downloading', release.tag_name, 'from', asset.browser_download_url);
  await downloadFile(asset.browser_download_url, temp);

  if (expectedHash) {
    const downloadedHash = await sha256File(temp);
    if (downloadedHash !== expectedHash) {
      throw new Error(`Checksum mismatch for ${ASSET_NAME}: expected ${expectedHash}, got ${downloadedHash}`);
    }
  }

  if (fs.existsSync(target)) fs.unlinkSync(target);
  fs.renameSync(temp, target);
  console.log('[cloudflared] Installed', release.tag_name, target, `(${fs.statSync(target).size} bytes)`);
}

main().catch(failSoft);
