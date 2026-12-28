const { app, BrowserWindow, ipcMain, dialog, session, shell, clipboard, net, webContents, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');

app.setName('WebMediaPool');
if (process.platform === 'win32') app.setAppUserModelId('com.local.webmediapool');

// 拦截 Electron 31 帧销毁导致的底层竞态异常，防止弹出报错框打断批量任务
process.on('uncaughtException', (err) => {
  const msg = err && err.message ? err.message : String(err);
  if (/Render frame was disposed|WebFrameMain|Object has been destroyed|WebContents/i.test(msg)) {
    console.warn('Ignored disposed frame error:', msg);
    return;
  }
  console.error('Main uncaughtException:', err);
});

process.on('unhandledRejection', (reason) => {
  console.warn('Main unhandledRejection:', reason);
});

app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const chromeVer = process.versions.chrome || '126.0.0.0';
const majorVer = chromeVer.split('.')[0];
const CLEAN_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`;
const MEDIA_ACCEPT = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,video/*,*/*;q=0.8';
app.userAgentFallback = CLEAN_UA;

const PARTITION = 'persist:webmediapool';
const BRIDGE_PORT = 17895;
let mainWindow;
let browserSession;
let blockAdPopups = true;
let powerSaveId = null;

const batchStates = new Map();
const domainStrategyCache = new Map();

function getBatchState(batchId) {
  if (!batchStates.has(batchId)) {
    batchStates.set(batchId, { hashes: new Set(), usedNames: new Set() });
  }
  return batchStates.get(batchId);
}

function sanitizeName(name, maxLen = 80) {
  return String(name || 'file')
    .replace(/[<>:"/\\|?*\x00-\x1F®™©•]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, maxLen) || 'media';
}

function inferExt(url, mime) {
  const map = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
    'image/bmp': 'bmp',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'video/x-m4v': 'm4v',
    'video/ogg': 'ogv'
  };
  if (mime && map[mime]) return map[mime];
  const m = String(url).split('?')[0].match(/\.(jpg|jpeg|png|webp|gif|svg|avif|bmp|mp4|webm|mov|m4v|ogv)$/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

function setHeaderCaseInsensitive(headers, targetKey, value) {
  const lower = targetKey.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) delete headers[k];
  }
  headers[targetKey] = value;
}

function startLocalBridge() {
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && req.url === '/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, app: 'WebMediaPool' }));
      return;
    }

    if (req.method === 'POST' && req.url === '/push-images') {
      const chunks = [];
      let total = 0;
      const MAX_BYTES = 20 * 1024 * 1024;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total <= MAX_BYTES) chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const count = Array.isArray(payload.images) ? payload.images.length : 0;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('external-images', payload);
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, received: count }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      });
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  server.on('error', (err) => {
    console.warn('Bridge port unavailable:', err.message);
  });
  server.listen(BRIDGE_PORT, '127.0.0.1');
}

app.on('web-contents-created', (_, contents) => {
  try {
    contents.setUserAgent(CLEAN_UA);
    contents.setBackgroundThrottling(false);

    if (contents.getType() === 'webview') {
      contents.setWindowOpenHandler(() => {
        if (blockAdPopups) {
          return { action: 'deny' };
        }
        return { action: 'allow' };
      });
    }
  } catch {}
});

function createWindow() {
  browserSession = session.fromPartition(PARTITION);
  browserSession.setUserAgent(CLEAN_UA, 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7');

  browserSession.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    try {
      const reqHeaders = { ...details.requestHeaders };
      setHeaderCaseInsensitive(reqHeaders, 'User-Agent', CLEAN_UA);
      for (const k of Object.keys(reqHeaders)) {
        const lk = k.toLowerCase();
        if (lk === 'sec-ch-ua' || lk === 'sec-ch-ua-full-version-list') {
          const val = String(reqHeaders[k] || '');
          if (/electron|imaget|webmediapool/i.test(val)) {
            reqHeaders[k] = `"Chromium";v="${majorVer}", "Not/A)Brand";v="8", "Google Chrome";v="${majorVer}"`;
          }
        }
      }
      callback({ requestHeaders: reqHeaders });
    } catch {
      callback({ requestHeaders: details.requestHeaders });
    }
  });

  browserSession.webRequest.onCompleted({ urls: ['<all_urls>'] }, (details) => {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (details.statusCode < 200 || details.statusCode >= 300) return;
      if (!/^https?:\/\//i.test(details.url)) return;

      const cleanUrl = details.url.split('?')[0].toLowerCase();
      if (/\.(m3u8|mpd|m4s|ts)$/i.test(cleanUrl)) return;

      const headers = details.responseHeaders || {};
      const ctKey = Object.keys(headers).find(k => k.toLowerCase() === 'content-type');
      const ct = ctKey ? headers[ctKey].join(';').toLowerCase() : '';

      const isVideo = details.resourceType === 'media'
        || ct.includes('video/')
        || /\.(mp4|webm|mov|m4v|ogv)$/i.test(cleanUrl);
      const isImage = details.resourceType === 'image'
        || ct.includes('image/')
        || /\.(jpg|jpeg|png|webp|gif|svg|avif|bmp)$/i.test(cleanUrl);

      if (!isImage && !isVideo) return;

      const lenKey = Object.keys(headers).find(k => k.toLowerCase() === 'content-length');
      const size = lenKey ? parseInt(headers[lenKey][0], 10) || 0 : 0;

      mainWindow.webContents.send('image-detected', {
        url: details.url,
        mime: ct.split(';')[0].trim(),
        size,
        referer: details.referrer || '',
        mediaType: isVideo ? 'video' : 'image'
      });
    } catch {}
  });

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 900,
    minWidth: 320,
    minHeight: 260,
    resizable: true,
    maximizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  mainWindow.webContents.setBackgroundThrottling(false);
  mainWindow.loadFile('index.html');
  startLocalBridge();
}

ipcMain.handle('get-default-dir', () => path.join(app.getPath('downloads'), 'WebMediaPool'));

ipcMain.handle('select-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory']
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('open-folder', async (_, dirPath) => {
  if (dirPath) {
    await fs.promises.mkdir(dirPath, { recursive: true });
    await shell.openPath(dirPath);
  }
});

ipcMain.handle('copy-text', (_, text) => {
  clipboard.writeText(String(text || ''));
  return true;
});

ipcMain.handle('begin-batch', (_, batchId) => {
  batchStates.set(batchId, { hashes: new Set(), usedNames: new Set() });
  return true;
});

ipcMain.handle('end-batch', (_, batchId) => {
  batchStates.delete(batchId);
  return true;
});

ipcMain.handle('clear-browser-cache', async () => {
  try {
    if (browserSession) await browserSession.clearCache();
  } catch {}
  return true;
});

ipcMain.handle('set-block-popups', (_, enabled) => {
  blockAdPopups = Boolean(enabled);
  return true;
});

ipcMain.handle('set-keep-awake', (_, enabled) => {
  if (enabled) {
    if (powerSaveId === null || !powerSaveBlocker.isStarted(powerSaveId)) {
      powerSaveId = powerSaveBlocker.start('prevent-app-suspension');
    }
  } else {
    if (powerSaveId !== null && powerSaveBlocker.isStarted(powerSaveId)) {
      powerSaveBlocker.stop(powerSaveId);
    }
    powerSaveId = null;
  }
  return true;
});

ipcMain.handle('capture-webview-slice', async (_, { webContentsId }) => {
  try {
    const wc = webContents.fromId(Number(webContentsId));
    if (!wc || wc.isDestroyed() || wc.isCrashed()) {
      return { ok: false, error: 'WebView not ready' };
    }
    const img = await wc.capturePage();
    if (!img || img.isEmpty()) {
      return { ok: false, error: 'Empty slice' };
    }
    return {
      ok: true,
      dataUrl: img.toDataURL(),
      size: img.getSize()
    };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

function buildStrategies(target, referer) {
  const makeFetch = (fn) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90000);
    return fn(ctrl.signal).finally(() => clearTimeout(timer));
  };

  return [
    () => makeFetch((signal) => browserSession.fetch(target, {
      signal,
      headers: {
        'User-Agent': CLEAN_UA,
        'Accept': MEDIA_ACCEPT,
        'Referer': referer || target
      }
    })),
    () => makeFetch((signal) => session.defaultSession.fetch(target, {
      signal,
      headers: {
        'User-Agent': CLEAN_UA,
        'Accept': MEDIA_ACCEPT
      },
      referrerPolicy: 'no-referrer'
    })),
    () => makeFetch((signal) => net.fetch(target, {
      signal,
      headers: {
        'User-Agent': CLEAN_UA,
        'Accept': MEDIA_ACCEPT
      },
      bypassCustomProtocolHandlers: true
    }))
  ];
}

async function fetchWithStrategies(target, referer) {
  let host = '';
  try { host = new URL(target).hostname; } catch {}

  const strategies = buildStrategies(target, referer);
  const preferred = host && domainStrategyCache.has(host) ? domainStrategyCache.get(host) : 0;
  const order = [preferred, ...[0, 1, 2].filter(i => i !== preferred)];

  let lastErr = 'Unknown error';
  for (const idx of order) {
    try {
      const resp = await strategies[idx]();
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status}`;
        continue;
      }
      const mime = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length === 0) {
        lastErr = 'Empty body';
        continue;
      }
      if (mime && (mime.includes('text/html') || mime.includes('application/json'))) {
        lastErr = `Got ${mime} instead of media`;
        continue;
      }
      if (host) domainStrategyCache.set(host, idx);
      return { ok: true, buf, mime, finalUrl: target };
    } catch (err) {
      lastErr = err.name === 'AbortError' ? 'Timeout 90s' : (err.message || String(err));
    }
  }
  return { ok: false, error: lastErr };
}

async function streamResponseToTemp(resp, tmpPath) {
  const md5 = crypto.createHash('md5');
  let totalBytes = 0;
  const fh = await fs.promises.open(tmpPath, 'w');
  try {
    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length > 0) {
          const buf = Buffer.from(value);
          await fh.write(buf);
          md5.update(buf);
          totalBytes += buf.length;
        }
      }
    } else {
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length > 0) {
        await fh.write(buf);
        md5.update(buf);
        totalBytes = buf.length;
      }
    }
  } finally {
    await fh.close();
  }
  return { totalBytes, hash: md5.digest('hex') };
}

ipcMain.handle('download-and-save-direct', async (_, { url, fallbackUrl, referer, batchId, dedupMd5, saveDir, subfolder, filename }) => {
  try {
    const targetDir = subfolder ? path.join(saveDir, sanitizeName(subfolder, 70)) : saveDir;
    await fs.promises.mkdir(targetDir, { recursive: true });

    const tryUrls = fallbackUrl && fallbackUrl !== url ? [url, fallbackUrl] : [url];
    let lastErr = 'Unknown error';

    for (const target of tryUrls) {
      let host = '';
      try { host = new URL(target).hostname; } catch {}

      const strategies = buildStrategies(target, referer);
      const preferred = host && domainStrategyCache.has(host) ? domainStrategyCache.get(host) : 0;
      const order = [preferred, ...[0, 1, 2].filter(i => i !== preferred)];

      for (const idx of order) {
        const tmpPath = path.join(targetDir, `.tmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
        try {
          const resp = await strategies[idx]();
          if (!resp.ok) {
            lastErr = `HTTP ${resp.status}`;
            continue;
          }
          const mime = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          if (mime && (mime.includes('text/html') || mime.includes('application/json'))) {
            lastErr = `Got ${mime} instead of media`;
            continue;
          }

          const { totalBytes, hash } = await streamResponseToTemp(resp, tmpPath);
          if (totalBytes === 0) {
            await fs.promises.unlink(tmpPath).catch(() => {});
            lastErr = 'Empty body';
            continue;
          }

          if (host) domainStrategyCache.set(host, idx);

          const st = batchId ? getBatchState(batchId) : { hashes: new Set(), usedNames: new Set() };
          if (dedupMd5 && batchId) {
            if (st.hashes.has(hash)) {
              await fs.promises.unlink(tmpPath).catch(() => {});
              return { ok: true, duplicate: true, hash };
            }
            st.hashes.add(hash);
          }

          const safeBase = sanitizeName(filename, 80);
          const safeExt = inferExt(resp.url || target, mime).replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';

          let finalName = `${safeBase}.${safeExt}`;
          let nameIdx = 1;
          while (st.usedNames.has(finalName.toLowerCase()) || fs.existsSync(path.join(targetDir, finalName))) {
            finalName = `${safeBase}_${nameIdx++}.${safeExt}`;
          }
          st.usedNames.add(finalName.toLowerCase());

          const fullPath = path.join(targetDir, finalName);
          await fs.promises.rename(tmpPath, fullPath);
          return { ok: true, duplicate: false, path: fullPath };
        } catch (err) {
          await fs.promises.unlink(tmpPath).catch(() => {});
          lastErr = err.name === 'AbortError' ? 'Timeout 90s' : (err.message || String(err));
        }
      }
    }
    return { ok: false, error: lastErr };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('fetch-image-raw', async (_, { url, fallbackUrl, referer, batchId, dedupMd5 }) => {
  const tryUrls = fallbackUrl && fallbackUrl !== url ? [url, fallbackUrl] : [url];
  let lastErr = 'Unknown error';

  for (const target of tryUrls) {
    const res = await fetchWithStrategies(target, referer);
    if (!res.ok) {
      lastErr = res.error;
      continue;
    }

    const hash = crypto.createHash('md5').update(res.buf).digest('hex');
    if (dedupMd5 && batchId) {
      const st = getBatchState(batchId);
      if (st.hashes.has(hash)) {
        return { ok: true, duplicate: true, hash };
      }
      st.hashes.add(hash);
    }

    return {
      ok: true,
      duplicate: false,
      buffer: res.buf,
      mime: res.mime,
      ext: inferExt(res.finalUrl, res.mime),
      hash,
      finalUrl: res.finalUrl
    };
  }
  return { ok: false, error: lastErr };
});

ipcMain.handle('save-image-file', async (_, { batchId, buffer, saveDir, subfolder, filename, ext }) => {
  try {
    const targetDir = subfolder ? path.join(saveDir, sanitizeName(subfolder, 70)) : saveDir;
    await fs.promises.mkdir(targetDir, { recursive: true });

    const st = batchId ? getBatchState(batchId) : { usedNames: new Set() };
    const safeBase = sanitizeName(filename, 80);
    const safeExt = (ext || 'jpg').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';

    let finalName = `${safeBase}.${safeExt}`;
    let idx = 1;
    while (st.usedNames.has(finalName.toLowerCase()) || fs.existsSync(path.join(targetDir, finalName))) {
      finalName = `${safeBase}_${idx++}.${safeExt}`;
    }
    st.usedNames.add(finalName.toLowerCase());

    const fullPath = path.join(targetDir, finalName);
    await fs.promises.writeFile(fullPath, Buffer.from(buffer));
    return { ok: true, path: fullPath };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (powerSaveId !== null && powerSaveBlocker.isStarted(powerSaveId)) {
    powerSaveBlocker.stop(powerSaveId);
  }
  if (process.platform !== 'darwin') app.quit();
});
