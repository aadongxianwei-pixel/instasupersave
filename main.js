const { app, BrowserWindow, ipcMain, dialog, session, shell, clipboard, net, webContents } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');

app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');

const chromeVer = process.versions.chrome || '126.0.0.0';
const majorVer = chromeVer.split('.')[0];
const CLEAN_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`;
const IMG_ACCEPT = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';
app.userAgentFallback = CLEAN_UA;

const PARTITION = 'persist:browser';
const BRIDGE_PORT = 17890;
let mainWindow;
let browserSession;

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
    .slice(0, maxLen) || 'image';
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
    'image/bmp': 'bmp'
  };
  if (mime && map[mime]) return map[mime];
  const m = String(url).split('?')[0].match(/\.(jpg|jpeg|png|webp|gif|svg|avif|bmp)$/i);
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
      res.end(JSON.stringify({ ok: true, app: 'ImagetPro' }));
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
  contents.setUserAgent(CLEAN_UA);
});

function createWindow() {
  browserSession = session.fromPartition(PARTITION);
  browserSession.setUserAgent(CLEAN_UA, 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7');

  browserSession.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const reqHeaders = { ...details.requestHeaders };
    setHeaderCaseInsensitive(reqHeaders, 'User-Agent', CLEAN_UA);
    for (const k of Object.keys(reqHeaders)) {
      const lk = k.toLowerCase();
      if (lk === 'sec-ch-ua' || lk === 'sec-ch-ua-full-version-list') {
        const val = String(reqHeaders[k] || '');
        if (/electron|imaget/i.test(val)) {
          reqHeaders[k] = `"Chromium";v="${majorVer}", "Not/A)Brand";v="8", "Google Chrome";v="${majorVer}"`;
        }
      }
    }
    callback({ requestHeaders: reqHeaders });
  });

  browserSession.webRequest.onCompleted({ urls: ['<all_urls>'] }, (details) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (details.statusCode < 200 || details.statusCode >= 300) return;
    if (!/^https?:\/\//i.test(details.url)) return;

    const headers = details.responseHeaders || {};
    const ctKey = Object.keys(headers).find(k => k.toLowerCase() === 'content-type');
    const ct = ctKey ? headers[ctKey].join(';').toLowerCase() : '';
    const isImage = details.resourceType === 'image' || ct.includes('image/');
    if (!isImage) return;

    const lenKey = Object.keys(headers).find(k => k.toLowerCase() === 'content-length');
    const size = lenKey ? parseInt(headers[lenKey][0], 10) || 0 : 0;

    mainWindow.webContents.send('image-detected', {
      url: details.url,
      mime: ct.split(';')[0].trim(),
      size,
      referer: details.referrer || ''
    });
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
      nodeIntegration: false
    }
  });

  mainWindow.loadFile('index.html');
  startLocalBridge();
}

ipcMain.handle('get-default-dir', () => path.join(app.getPath('downloads'), 'ImagetPro'));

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const { spawn } = require('child_process');

let koffiMouse = null;
try {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  koffiMouse = {
    SetCursorPos: user32.func('bool __stdcall SetCursorPos(int X, int Y)'),
    mouse_event: user32.func('void __stdcall mouse_event(uint32_t dwFlags, int dx, int dy, uint32_t dwData, uintptr_t dwExtraInfo)')
  };
} catch {}

let psMouseProc = null;
let psStderrBuf = '';

function ensureWindowsMouseWorker() {
  if (psMouseProc && !psMouseProc.killed) return psMouseProc;
  psStderrBuf = '';
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const psScript = [
    'try {',
    '  Add-Type -TypeDefinition @"',
    '  using System;',
    '  using System.Runtime.InteropServices;',
    '  public class NativeMouse {',
    '    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
    '    [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);',
    '    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);',
    '    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);',
    '    public static void Init() {',
    '      try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { try { SetProcessDPIAware(); } catch {} }',
    '    }',
    '    public static void ClickAt(int x, int y, int holdMs) {',
    '      SetCursorPos(x, y);',
    '      System.Threading.Thread.Sleep(30);',
    '      mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);',
    '      System.Threading.Thread.Sleep(holdMs);',
    '      mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);',
    '    }',
    '  }',
    '"@',
    '  [NativeMouse]::Init()',
    '  $sr = New-Object System.IO.StreamReader([System.Console]::OpenStandardInput())',
    '  while (($line = $sr.ReadLine()) -ne $null) {',
    '    $parts = $line.Split(",")',
    '    if ($parts.Length -ge 2) {',
    '      [NativeMouse]::ClickAt([int]$parts[0], [int]$parts[1], 55)',
    '      [Console]::Out.WriteLine("OK")',
    '      [Console]::Out.Flush()',
    '    }',
    '  }',
    '} catch {',
    '  [Console]::Error.WriteLine($_.Exception.ToString())',
    '  exit 1',
    '}'
  ].join('\r\n');

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  psMouseProc = spawn(
    psExe,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
  );
  psMouseProc.stderr.on('data', (d) => { psStderrBuf += d.toString(); });
  psMouseProc.on('exit', () => { psMouseProc = null; });
  return psMouseProc;
}

async function osClickWindows(physX, physY) {
  const tx = Math.round(physX);
  const ty = Math.round(physY);

  // 优先使用 koffi 直接调用 user32.dll（毫秒级，最稳定）
  if (koffiMouse) {
    koffiMouse.SetCursorPos(tx, ty);
    await sleep(30);
    koffiMouse.mouse_event(0x0002, 0, 0, 0, 0);
    await sleep(55);
    koffiMouse.mouse_event(0x0004, 0, 0, 0, 0);
    return 'koffi';
  }

  // 兜底：修复后的 PowerShell（出错会真实抛出，不再吞错）
  await new Promise((resolve, reject) => {
    const proc = ensureWindowsMouseWorker();
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('PowerShell 响应超时: ' + (psStderrBuf || '建议执行 npm install koffi')));
    }, 10000);
    const onData = (chunk) => {
      if (chunk.toString().includes('OK')) { cleanup(); resolve(); }
    };
    const onExit = (code) => {
      cleanup();
      reject(new Error('PowerShell 退出(' + code + '): ' + psStderrBuf));
    };
    const onErr = (err) => { cleanup(); reject(err); };
    const cleanup = () => {
      clearTimeout(timer);
      proc.stdout.off('data', onData);
      proc.off('exit', onExit);
      proc.off('error', onErr);
    };
    proc.stdout.on('data', onData);
    proc.once('exit', onExit);
    proc.once('error', onErr);
    proc.stdin.write(tx + ',' + ty + '\n');
  });
  return 'powershell';
}

ipcMain.handle('native-click', async (_, { mode = 'cdp', target, webContentsId, x, y, appX, appY, button = 'left', clickCount = 1 }) => {
  try {
    if (mode === 'os') {
      if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '主窗口不可用' };
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      await sleep(50);

      const bounds = mainWindow.getContentBounds();
      const zoom = mainWindow.webContents.getZoomFactor() || 1;
      const dipPoint = {
        x: bounds.x + Math.round(Number(appX) * zoom),
        y: bounds.y + Math.round(Number(appY) * zoom)
      };
      const phys = process.platform === 'win32' ? screen.dipToScreenPoint(dipPoint) : dipPoint;
      if (process.platform !== 'win32') {
        return { ok: false, error: '系统级鼠标当前仅支持 Windows，请使用底层CDP注入' };
      }
      const engine = await osClickWindows(phys.x, phys.y);
      return { ok: true, mode: 'os-' + engine, x: phys.x, y: phys.y };
    }

    let wc = null;
    if (target === 'webview') {
      if (typeof webContentsId === 'number') wc = webContents.fromId(webContentsId);
      if (!wc || wc.isDestroyed()) {
        wc = webContents.getAllWebContents().find(c => c.getType() === 'webview' && !c.isDestroyed()) || null;
      }
    } else {
      wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
    }
    if (!wc || wc.isDestroyed()) return { ok: false, error: '未找到目标 webContents' };

    const tx = Math.round(Number(x));
    const ty = Math.round(Number(y));
    if (!Number.isFinite(tx) || !Number.isFinite(ty)) return { ok: false, error: '坐标无效' };

    try { wc.focus(); } catch {}

    try {
      const dbg = wc.debugger;
      if (!dbg.isAttached()) dbg.attach('1.3');
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tx, y: ty, pointerType: 'mouse' });
      await sleep(30);
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: tx, y: ty, button, clickCount, pointerType: 'mouse' });
      await sleep(55);
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tx, y: ty, button, clickCount, pointerType: 'mouse' });
      return { ok: true, mode: 'cdp', x: tx, y: ty };
    } catch {
      wc.sendInputEvent({ type: 'mouseMove', x: tx, y: ty });
      await sleep(25);
      wc.sendInputEvent({ type: 'mouseDown', x: tx, y: ty, button, clickCount });
      await sleep(50);
      wc.sendInputEvent({ type: 'mouseUp', x: tx, y: ty, button, clickCount });
      return { ok: true, mode: 'sendInputEvent', x: tx, y: ty };
    }
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('begin-batch', (_, batchId) => {
  batchStates.set(batchId, { hashes: new Set(), usedNames: new Set() });
  return true;
});

ipcMain.handle('end-batch', (_, batchId) => {
  batchStates.delete(batchId);
  return true;
});

async function fetchWithStrategies(target, referer) {
  let host = '';
  try { host = new URL(target).hostname; } catch {}

  const strategies = [
    () => browserSession.fetch(target, {
      headers: {
        'User-Agent': CLEAN_UA,
        'Accept': IMG_ACCEPT,
        'Referer': referer || target
      }
    }),
    () => session.defaultSession.fetch(target, {
      headers: {
        'User-Agent': CLEAN_UA,
        'Accept': IMG_ACCEPT
      },
      referrerPolicy: 'no-referrer'
    }),
    () => net.fetch(target, {
      headers: {
        'User-Agent': CLEAN_UA,
        'Accept': IMG_ACCEPT
      },
      bypassCustomProtocolHandlers: true
    })
  ];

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
      if (mime && mime.includes('text/html')) {
        lastErr = 'Got HTML instead of image';
        continue;
      }
      if (host) domainStrategyCache.set(host, idx);
      return { ok: true, buf, mime, finalUrl: target };
    } catch (err) {
      lastErr = err.message || String(err);
    }
  }
  return { ok: false, error: lastErr };
}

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
    const targetDir = subfolder ? path.join(saveDir, sanitizeName(subfolder, 50)) : saveDir;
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
  if (process.platform !== 'darwin') app.quit();
});
