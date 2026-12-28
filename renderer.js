const webview = document.getElementById('webview');
const urlInput = document.getElementById('urlInput');
const grid = document.getElementById('grid');
const saveDirInput = document.getElementById('saveDirInput');
const statusText = document.getElementById('statusText');
const batchStatus = document.getElementById('batchStatus');
const btnAutoScroll = document.getElementById('btnAutoScroll');
const btnSaveAll = document.getElementById('btnSaveAll');
const progressWrap = document.getElementById('progressWrap');
const progressBar = document.getElementById('progressBar');
const renameTpl = document.getElementById('renameTpl');
const renamePreview = document.getElementById('renamePreview');
const scrollIntervalInput = document.getElementById('scrollIntervalMs');
const scrollStepInput = document.getElementById('scrollStepPx');
const pageInfo = document.getElementById('pageInfo');
const btnPrevPage = document.getElementById('btnPrevPage');
const btnNextPage = document.getElementById('btnNextPage');
const sourceFilterEl = document.getElementById('sourceFilter');

const PAGE_SIZE = 60;
const SELECTOR_STORE_KEY = 'wmpCustomNextSelectors';
const POOL_STORE_KEY = 'wmpUrlPoolV1';
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv']);
const ALL_DEFAULT_EXTS = ['jpg', 'png', 'webp', 'gif', 'svg', 'avif', 'mp4', 'webm', 'mov', 'm4v', 'ogv'];

const imagesMap = new Map();
const renderedKeys = new Set();
const urlTitleCache = new Map();

let currentPage = 1;
let seqCounter = 0;
let saveDir = '';
let scrollTimer = null;
let autoScrolling = false;
let batchRunning = false;
let batchAbort = false;
let dlRunning = false;
let dlAbort = false;
let statsTimer = null;
let lastPageClickTime = 0;
let selectedSource = 'all';

// ========== 弹窗与广告拦截控制 ==========
const chkBlockPopups = document.getElementById('chkBlockPopups');
const chkAutoCloseAds = document.getElementById('chkAutoCloseAds');
const btnCloseAdsNow = document.getElementById('btnCloseAdsNow');

chkBlockPopups.addEventListener('change', () => {
  window.api.setBlockPopups(chkBlockPopups.checked);
});

// ========== 翻页按钮自定义 ==========
let customNextSelectors = {};
try {
  customNextSelectors = JSON.parse(localStorage.getItem(SELECTOR_STORE_KEY) || '{}') || {};
} catch {
  customNextSelectors = {};
}
function saveCustomSelectors() {
  try { localStorage.setItem(SELECTOR_STORE_KEY, JSON.stringify(customNextSelectors)); } catch {}
}
function getCurrentHost() {
  try { return new URL(webview.getURL()).hostname; } catch { return ''; }
}
function updatePickStatus() {
  const host = getCurrentHost();
  if (host && customNextSelectors[host]) {
    batchStatus.textContent = `已记住 ${host} 翻页按钮`;
  }
}

// ========== 链接总池子 ==========
const poolUrlsInput = document.getElementById('poolUrlsInput');
const poolCountEl = document.getElementById('poolCount');
const poolStatusEl = document.getElementById('poolStatus');
const poolBodyEl = document.getElementById('poolBody');
const btnPoolToggle = document.getElementById('btnPoolToggle');
const btnPoolStart = document.getElementById('btnPoolStart');
const btnPoolDedupe = document.getElementById('btnPoolDedupe');
const btnPoolClear = document.getElementById('btnPoolClear');
const poolScrollStepsEl = document.getElementById('poolScrollSteps');
const poolWaitSecEl = document.getElementById('poolWaitSec');
const poolFullScreenshotEl = document.getElementById('poolFullScreenshot');
const poolClearPerSiteEl = document.getElementById('poolClearPerSite');
const poolSeqInput = document.getElementById('poolSeqInput');

let poolRunning = false;
let poolAbort = false;

function parsePoolLines(rawText) {
  return String(rawText || '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
    .map(u => /^https?:\/\//i.test(u) ? u : 'https://' + u);
}

function savePoolState() {
  try {
    localStorage.setItem(POOL_STORE_KEY, JSON.stringify({
      urlsText: poolUrlsInput.value,
      seq: Math.max(1, Number(poolSeqInput.value) || 1),
      scrollSteps: Number(poolScrollStepsEl.value) || 20,
      waitSec: Number(poolWaitSecEl.value) || 3,
      fullScreenshot: poolFullScreenshotEl.checked,
      clearPerSite: poolClearPerSiteEl.checked
    }));
  } catch {}
  poolCountEl.textContent = parsePoolLines(poolUrlsInput.value).length;
}

function loadPoolState() {
  try {
    const saved = JSON.parse(localStorage.getItem(POOL_STORE_KEY) || 'null');
    if (saved) {
      if (typeof saved.urlsText === 'string') poolUrlsInput.value = saved.urlsText;
      if (saved.seq) poolSeqInput.value = saved.seq;
      if (saved.scrollSteps !== undefined) poolScrollStepsEl.value = saved.scrollSteps;
      if (saved.waitSec !== undefined) poolWaitSecEl.value = saved.waitSec;
      if (saved.fullScreenshot !== undefined) poolFullScreenshotEl.checked = Boolean(saved.fullScreenshot);
      if (saved.clearPerSite !== undefined) poolClearPerSiteEl.checked = Boolean(saved.clearPerSite);
    }
  } catch {}
  poolCountEl.textContent = parsePoolLines(poolUrlsInput.value).length;
}

btnPoolToggle.addEventListener('click', () => {
  const hidden = poolBodyEl.classList.toggle('hidden');
  btnPoolToggle.textContent = hidden ? '展开' : '收起';
});
poolUrlsInput.addEventListener('input', savePoolState);
poolSeqInput.addEventListener('input', savePoolState);
poolScrollStepsEl.addEventListener('input', savePoolState);
poolWaitSecEl.addEventListener('input', savePoolState);
poolFullScreenshotEl.addEventListener('change', savePoolState);
poolClearPerSiteEl.addEventListener('change', savePoolState);

btnPoolDedupe.addEventListener('click', () => {
  const list = Array.from(new Set(parsePoolLines(poolUrlsInput.value)));
  poolUrlsInput.value = list.join('\n');
  savePoolState();
  poolStatusEl.textContent = `已去重，剩余 ${list.length} 条`;
});

btnPoolClear.addEventListener('click', () => {
  if (poolRunning) return;
  poolUrlsInput.value = '';
  poolSeqInput.value = 1;
  savePoolState();
  poolStatusEl.textContent = '已清空链接总池子';
});

let filterState = {
  exts: new Set(ALL_DEFAULT_EXTS),
  minW: 0, maxW: 99999,
  minH: 0, maxH: 99999,
  include: [], exclude: [],
  sortBy: 'order'
};

(async () => {
  saveDir = await window.api.getDefaultDir();
  saveDirInput.value = saveDir;
  window.api.setBlockPopups(chkBlockPopups.checked);
  loadPoolState();
  updateRenamePreview();
  updateCounters();
})();

function getScrollIntervalMs() {
  const v = Number(scrollIntervalInput.value);
  return Number.isFinite(v) && v >= 100 ? Math.min(v, 60000) : 1800;
}

function getScrollStepPx() {
  const v = Number(scrollStepInput.value);
  return Number.isFinite(v) && v >= 100 ? Math.min(v, 5000) : 750;
}

function getDlConcurrency() {
  const el = document.getElementById('dlConcurrency');
  const v = el ? Number(el.value) : 12;
  return Number.isFinite(v) && v >= 1 ? Math.min(Math.round(v), 50) : 12;
}

function getDlDelayMs() {
  const el = document.getElementById('dlDelayMs');
  const v = el ? Number(el.value) : 0;
  return Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 10000) : 0;
}

function cleanPageUrl(u) {
  try {
    const parsed = new URL(u);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return String(u || '');
  }
}

function getDomain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'site'; }
}

function safePageTitle() {
  try { return (webview.getTitle() || getDomain(webview.getURL())).trim().slice(0, 50); } catch { return 'page'; }
}

function makeSourceKey(domain, title) {
  return `${domain || 'site'}|${(title || domain || 'page').trim().slice(0, 45)}`;
}

function makeFolderLabel(img) {
  const t = (img.pageTitle || '').trim();
  const d = (img.domain || 'site').trim();
  if (!t || t === d) return d;
  return `${d} - ${t}`.slice(0, 55);
}

function tryUpgradeUrl(rawUrl, isVideo = false) {
  if (isVideo || !document.getElementById('chkUpgradeOrig').checked) return rawUrl;
  try {
    let upgraded = rawUrl.replace(
      /_(\d+x\d*|\d*x\d+|pico|icon|thumb|small|compact|medium|large|grande)(?=\.(jpg|jpeg|png|webp|gif)(\?|$))/i,
      ''
    );
    const u = new URL(upgraded);
    if (u.searchParams.has('width') && Number(u.searchParams.get('width')) < 1500) {
      u.searchParams.delete('width');
      upgraded = u.href;
    }
    return upgraded;
  } catch {
    return rawUrl;
  }
}

function getExt(url, mime = '') {
  if (mime.includes('mp4')) return 'mp4';
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('quicktime')) return 'mov';
  if (mime.includes('x-m4v')) return 'm4v';
  if (mime.includes('video/ogg')) return 'ogv';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  if (mime.includes('svg')) return 'svg';
  if (mime.includes('avif')) return 'avif';
  const m = String(url).split('?')[0].match(/\.(jpg|jpeg|png|webp|gif|svg|avif|bmp|mp4|webm|mov|m4v|ogv)/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

function getBaseFilename(url) {
  try {
    const seg = new URL(url).pathname.split('/').pop() || 'media';
    return decodeURIComponent(seg).replace(/\.[^.]+$/, '') || 'media';
  } catch {
    return 'media';
  }
}

function formatName(img, index1) {
  const tpl = (renameTpl.value || '{name}').trim();
  const base = getBaseFilename(img.fallbackUrl || img.url);
  return tpl
    .replace(/\{name\}/g, base)
    .replace(/\{index:(\d+)\}/g, (_, pad) => String(index1).padStart(Number(pad), '0'))
    .replace(/\{index\}/g, String(index1))
    .replace(/\{width\}/g, String(img.width || 0))
    .replace(/\{height\}/g, String(img.height || 0))
    .replace(/\{domain\}/g, img.domain || 'site')
    .replace(/\{title\}/g, img.pageTitle || 'page');
}

function updateRenamePreview() {
  const sample = { url: 'https://polar.it/clip_403.jpg', width: 1800, height: 1800, domain: 'polar.it', pageTitle: 'ClipOn' };
  renamePreview.textContent = '示例: ' + formatName(sample, 1);
}
renameTpl.addEventListener('input', updateRenamePreview);

function matchesFilter(img) {
  if (selectedSource !== 'all' && img.sourceKey !== selectedSource) return false;
  if (!filterState.exts.has(img.ext)) return false;
  if (!img.isVideo) {
    if (img.width > 0 && (img.width < filterState.minW || img.width > filterState.maxW)) return false;
    if (img.height > 0 && (img.height < filterState.minH || img.height > filterState.maxH)) return false;
  }
  const hay = (img.filename + ' ' + img.url).toLowerCase();
  if (filterState.include.length && !filterState.include.some(k => hay.includes(k))) return false;
  if (filterState.exclude.length && filterState.exclude.some(k => hay.includes(k))) return false;
  return true;
}

function getVisibleSorted() {
  const list = Array.from(imagesMap.values()).filter(matchesFilter);
  switch (filterState.sortBy) {
    case 'areaDesc': list.sort((a, b) => (b.width * b.height) - (a.width * a.height)); break;
    case 'widthDesc': list.sort((a, b) => b.width - a.width); break;
    case 'nameAsc': list.sort((a, b) => a.filename.localeCompare(b.filename)); break;
    default: list.sort((a, b) => a.order - b.order);
  }
  return list;
}

function refreshSourceFilter() {
  const counts = new Map();
  for (const img of imagesMap.values()) {
    const k = img.sourceKey;
    if (!counts.has(k)) counts.set(k, { label: makeFolderLabel(img), count: 0 });
    counts.get(k).count++;
  }
  if (selectedSource !== 'all' && !counts.has(selectedSource)) {
    selectedSource = 'all';
  }

  const prev = selectedSource;
  sourceFilterEl.innerHTML = '';
  const optAll = document.createElement('option');
  optAll.value = 'all';
  optAll.textContent = `全部来源页面 (${imagesMap.size})`;
  sourceFilterEl.appendChild(optAll);

  for (const [key, info] of counts.entries()) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = `${info.label} (${info.count})`;
    sourceFilterEl.appendChild(opt);
  }
  sourceFilterEl.value = prev;
}

sourceFilterEl.addEventListener('change', () => {
  selectedSource = sourceFilterEl.value;
  currentPage = 1;
  renderCurrentPage();
});

function openLightbox(item) {
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lightboxImg');
  const lbVid = document.getElementById('lightboxVideo');
  if (item.isVideo) {
    lbImg.style.display = 'none';
    lbImg.src = '';
    lbVid.style.display = 'block';
    lbVid.src = item.url;
  } else {
    lbVid.pause();
    lbVid.style.display = 'none';
    lbVid.src = '';
    lbImg.style.display = 'block';
    lbImg.src = item.url;
  }
  lb.classList.add('open');
}

function createCardElement(img) {
  const card = document.createElement('div');
  card.className = `card${img.selected ? ' selected' : ''}`;
  card.dataset.key = img.url;
  const dim = img.width && img.height ? `${img.width}x${img.height}` : (img.isVideo ? '视频' : '...');
  const tip = `来源: ${makeFolderLabel(img)}\n页面: ${img.sourceUrl || img.referer}\n地址: ${img.url}`;
  const posterHtml = img.poster ? `<img src="${img.poster}" loading="lazy" />` : '';
  const mediaHtml = img.isVideo
    ? `<div class="video-thumb" title="${tip.replace(/"/g, '&quot;')}">${posterHtml}<span class="video-play">▶ 点击预览视频</span></div>`
    : `<img src="${img.fallbackUrl}" loading="lazy" title="${tip.replace(/"/g, '&quot;')}" />`;

  card.innerHTML = `
    <input type="checkbox" class="card-check" ${img.selected ? 'checked' : ''} />
    <span class="card-badge">${dim}</span>
    <span class="card-ext${img.isVideo ? ' video' : ''}">${img.ext}</span>
    ${mediaHtml}
    <div class="card-name" title="${tip.replace(/"/g, '&quot;')}">${img.filename}</div>
    <div class="card-btns">
      <button class="btn-save-one">保存</button>
      <button class="btn-copy-one">复制链</button>
    </div>
  `;

  card.querySelector('.card-check').addEventListener('change', (e) => {
    img.selected = e.target.checked;
    card.classList.toggle('selected', img.selected);
    updateCounters();
  });

  const badge = card.querySelector('.card-badge');
  if (img.isVideo) {
    card.querySelector('.video-thumb').addEventListener('click', () => openLightbox(img));
  } else {
    const elImg = card.querySelector('img');
    elImg.addEventListener('load', () => {
      if (!img.width && elImg.naturalWidth) {
        img.width = elImg.naturalWidth;
        img.height = elImg.naturalHeight;
        badge.textContent = `${img.width}x${img.height}`;
      }
    });
    elImg.addEventListener('click', () => openLightbox(img));
  }

  card.querySelector('.btn-copy-one').addEventListener('click', async () => {
    await window.api.copyText(img.url);
    statusText.textContent = '已复制媒体链接';
  });

  card.querySelector('.btn-save-one').addEventListener('click', () => downloadBatch([img]));
  return card;
}

function updateCounters() {
  refreshSourceFilter();
  const visible = getVisibleSorted();
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;

  const selectedCount = visible.filter(i => i.selected).length;
  document.getElementById('countTotal').textContent = imagesMap.size;
  document.getElementById('countVisible').textContent = visible.length;
  if (!dlRunning) {
    btnSaveAll.textContent = `全部保存 (${selectedCount})`;
    btnSaveAll.className = 'primary';
  }
  pageInfo.textContent = `列表显示：第 ${currentPage} / ${totalPages} 页（每页 ${PAGE_SIZE} 条）`;
  btnPrevPage.disabled = currentPage <= 1;
  btnNextPage.disabled = currentPage >= totalPages;
}

function scheduleCounters() {
  if (statsTimer) return;
  statsTimer = setTimeout(() => {
    statsTimer = null;
    updateCounters();
  }, 250);
}

function renderCurrentPage() {
  const visible = getVisibleSorted();
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;

  const start = (currentPage - 1) * PAGE_SIZE;
  const pageItems = visible.slice(start, start + PAGE_SIZE);

  grid.innerHTML = '';
  renderedKeys.clear();
  const frag = document.createDocumentFragment();
  pageItems.forEach((img) => {
    renderedKeys.add(img.url);
    frag.appendChild(createCardElement(img));
  });
  grid.appendChild(frag);
  grid.scrollTop = 0;
  updateCounters();
}

function addImage(raw, fromDom = false) {
  if (!raw || !raw.url || !/^https?:\/\//i.test(raw.url)) return;
  const cleanPath = raw.url.split('?')[0].toLowerCase();
  if (/\.(m3u8|mpd|m4s|ts)$/i.test(cleanPath)) return;

  const extGuess = getExt(raw.url, raw.mime || '');
  const isVideo = raw.mediaType === 'video' || VIDEO_EXTS.has(extGuess) || (raw.mime || '').includes('video/');
  const fallbackUrl = raw.url;
  const key = tryUpgradeUrl(fallbackUrl, isVideo);

  const refUrl = cleanPageUrl(raw.referer || webview.getURL() || '');
  const domain = getDomain(refUrl);
  let title = (raw.pageTitle || '').trim().slice(0, 50);

  if (fromDom && refUrl) {
    if (title) urlTitleCache.set(refUrl, title);
  } else if (!title) {
    if (urlTitleCache.has(refUrl)) {
      title = urlTitleCache.get(refUrl);
    } else if (refUrl === cleanPageUrl(webview.getURL())) {
      title = safePageTitle();
    } else {
      title = domain;
    }
  }
  const sourceKey = makeSourceKey(domain, title);

  if (imagesMap.has(key)) {
    const ex = imagesMap.get(key);
    if (raw.width > ex.width) ex.width = raw.width;
    if (raw.height > ex.height) ex.height = raw.height;
    if (raw.mime && !ex.mime) ex.mime = raw.mime;
    if (raw.poster && !ex.poster) ex.poster = raw.poster;

    if (fromDom && !ex.fromDom) {
      ex.fromDom = true;
      ex.referer = refUrl;
      ex.sourceUrl = refUrl;
      ex.domain = domain;
      ex.pageTitle = title;
      ex.sourceKey = sourceKey;
      scheduleCounters();
    }

    if (renderedKeys.has(key) && ex.width && ex.height) {
      const card = grid.querySelector(`.card[data-key="${CSS.escape(key)}"]`);
      if (card) card.querySelector('.card-badge').textContent = `${ex.width}x${ex.height}`;
    }
    return;
  }

  const item = {
    order: ++seqCounter,
    url: key,
    fallbackUrl,
    mime: raw.mime || '',
    ext: extGuess,
    isVideo,
    poster: raw.poster || '',
    width: raw.width || 0,
    height: raw.height || 0,
    filename: getBaseFilename(key),
    referer: refUrl,
    sourceUrl: refUrl,
    domain,
    pageTitle: title,
    sourceKey,
    fromDom,
    selected: true
  };
  imagesMap.set(key, item);

  if (filterState.sortBy === 'order' && currentPage === 1 && renderedKeys.size < PAGE_SIZE && matchesFilter(item)) {
    renderedKeys.add(key);
    grid.appendChild(createCardElement(item));
  }
  scheduleCounters();
}

async function scanDomImages(includeBg = false) {
  try {
    const res = await webview.executeJavaScript(`
      (() => {
        const out = [];
        const bestSrcset = (ss) => {
          if (!ss) return '';
          let best = '', maxW = -1;
          ss.split(',').forEach(p => {
            const [u, w] = p.trim().split(/\\s+/);
            const val = w ? parseFloat(w) : 0;
            if (u && val >= maxW) { maxW = val; best = u; }
          });
          return best;
        };
        const toAbs = (u) => { try { return new URL(u, location.href).href; } catch { return ''; } };

        document.querySelectorAll('img').forEach(img => {
          if (img.loading === 'lazy') img.loading = 'eager';
          const raw = bestSrcset(img.getAttribute('srcset'))
            || img.currentSrc
            || img.getAttribute('data-src')
            || img.getAttribute('data-lazy-src')
            || img.getAttribute('data-original')
            || img.src;
          const u = toAbs(raw);
          if (u && u.startsWith('http')) {
            out.push({ url: u, width: img.naturalWidth || 0, height: img.naturalHeight || 0, mediaType: 'image' });
          }
        });

        document.querySelectorAll('picture source[srcset]').forEach(s => {
          const u = toAbs(bestSrcset(s.getAttribute('srcset')));
          if (u && u.startsWith('http')) out.push({ url: u, width: 0, height: 0, mediaType: 'image' });
        });

        document.querySelectorAll('video').forEach(v => {
          const poster = toAbs(v.getAttribute('poster') || '');
          const vu = toAbs(v.currentSrc || v.getAttribute('src') || v.getAttribute('data-src') || '');
          if (vu && vu.startsWith('http')) {
            out.push({ url: vu, width: v.videoWidth || 0, height: v.videoHeight || 0, mediaType: 'video', poster });
          }
          if (poster && poster.startsWith('http')) {
            out.push({ url: poster, width: 0, height: 0, mediaType: 'image' });
          }
          v.querySelectorAll('source').forEach(s => {
            const su = toAbs(s.getAttribute('src') || s.getAttribute('data-src') || '');
            if (su && su.startsWith('http')) {
              out.push({ url: su, width: v.videoWidth || 0, height: v.videoHeight || 0, mediaType: 'video', mime: s.type || '', poster });
            }
          });
        });

        if (${includeBg ? 'true' : 'false'}) {
          const nodes = document.querySelectorAll('div, section, header, a, figure');
          for (let i = 0; i < Math.min(nodes.length, 1500); i++) {
            const bg = getComputedStyle(nodes[i]).backgroundImage;
            if (bg && bg !== 'none') {
              const m = bg.match(/url\\(["']?([^"')]+)["']?\\)/);
              if (m && m[1]) {
                const u = toAbs(m[1]);
                if (u && u.startsWith('http')) out.push({ url: u, width: 0, height: 0, mediaType: 'image' });
              }
            }
          }
        }
        return { title: document.title, href: location.href, items: out };
      })();
    `);
    if (res && res.items) {
      if (res.href && res.title) urlTitleCache.set(cleanPageUrl(res.href), res.title.trim().slice(0, 50));
      res.items.forEach(item => addImage({ ...item, referer: res.href, pageTitle: res.title }, true));
    }
  } catch {}
}

async function closeInPageAdsAndModals(force = false) {
  if (!force && !chkAutoCloseAds.checked) return 0;
  try {
    return await webview.executeJavaScript(`
      (() => {
        let closed = 0;
        const isCaptcha = (el) => {
          const s = ((el.id || '') + ' ' + (el.className || '') + ' ' + (el.getAttribute('src') || '')).toString().toLowerCase();
          return /turnstile|recaptcha|hcaptcha|captcha|challenge/.test(s);
        };
        const isVisible = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 6 || r.height < 6) return false;
          const st = getComputedStyle(el);
          return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
        };

        const closeWords = ['×', '✕', '✖', '╳', 'x', 'close', 'dismiss', 'no thanks', 'maybe later', 'skip', '关闭', '跳过', '跳过广告', '不再提示', 'accept', 'accept all', 'agree', 'got it'];
        const modalRoots = Array.from(document.querySelectorAll(
          '[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="popup" i], [class*="pop-up" i], [class*="newsletter" i], [class*="cookie" i], [class*="consent" i], [class*="interstitial" i], [id*="modal" i], [id*="popup" i], [id*="cookie" i], [class*="ad-box" i], [class*="ads" i], [id*="google_ads" i]'
        ));

        for (const root of modalRoots) {
          if (!isVisible(root) || isCaptcha(root)) continue;
          const tag = root.tagName.toLowerCase();
          if (tag === 'body' || tag === 'html' || tag === 'header' || tag === 'nav') continue;

          const st = getComputedStyle(root);
          const z = parseInt(st.zIndex, 10) || 0;
          const isFloating = st.position === 'fixed' || st.position === 'sticky' || st.position === 'absolute' || z >= 50 || root.getAttribute('role') === 'dialog';
          if (!isFloating) continue;

          const btns = root.querySelectorAll('button, [role="button"], a, span, i, svg');
          let clickedBtn = false;
          for (const b of btns) {
            if (!isVisible(b) || isCaptcha(b)) continue;
            if (b.tagName === 'A') {
              const href = (b.getAttribute('href') || '').trim();
              if (href && !href.startsWith('#') && !href.startsWith('javascript:')) continue;
            }
            const txt = (b.innerText || b.textContent || '').trim().toLowerCase();
            const aria = (b.getAttribute('aria-label') || '').toLowerCase();
            const title = (b.getAttribute('title') || '').toLowerCase();
            const cls = (b.className || '').toString().toLowerCase();

            const matchText = txt && txt.length <= 22 && closeWords.includes(txt);
            const matchAttr = /close|dismiss|shut|cancel/.test(aria + ' ' + title + ' ' + cls);
            if (matchText || matchAttr) {
              try { b.click(); clickedBtn = true; closed++; break; } catch {}
            }
          }

          if (!clickedBtn || isVisible(root)) {
            const r = root.getBoundingClientRect();
            const vw = window.innerWidth, vh = window.innerHeight;
            if (z >= 100 || root.getAttribute('role') === 'dialog' || (r.width >= vw * 0.7 && r.height >= vh * 0.5)) {
              if (!root.querySelector('iframe[src*="challenges.cloudflare"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"]')) {
                root.style.setProperty('display', 'none', 'important');
                closed++;
              }
            }
          }
        }

        const vw = window.innerWidth, vh = window.innerHeight;
        document.querySelectorAll('div, section, aside').forEach(el => {
          if (isCaptcha(el)) return;
          const st = getComputedStyle(el);
          if (st.position !== 'fixed') return;
          const z = parseInt(st.zIndex, 10) || 0;
          if (z < 900) return;
          const r = el.getBoundingClientRect();
          if (r.width >= vw * 0.85 && r.height >= vh * 0.85) {
            if (!el.querySelector('iframe[src*="challenges.cloudflare"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"]')) {
              el.style.setProperty('display', 'none', 'important');
              closed++;
            }
          }
        });

        if (getComputedStyle(document.documentElement).overflow === 'hidden') {
          document.documentElement.style.setProperty('overflow', 'auto', 'important');
        }
        if (document.body && getComputedStyle(document.body).overflow === 'hidden') {
          document.body.style.setProperty('overflow', 'auto', 'important');
        }
        return closed;
      })();
    `);
  } catch {
    return 0;
  }
}

btnCloseAdsNow.addEventListener('click', async () => {
  const n = await closeInPageAdsAndModals(true);
  statusText.textContent = n > 0 ? `已关闭/隐藏 ${n} 个页面弹窗或广告` : '当前页面未检测到可关闭的弹窗广告';
});

function loadImgFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
}

async function takeFullPageScreenshot(subfolderOverride = null) {
  try {
    const wcId = webview.getWebContentsId();
    const curUrl = webview.getURL() || '';
    const domain = getDomain(curUrl);
    const title = safePageTitle();
    const useSubfolder = document.getElementById('chkSubfolder').checked;

    let subfolder = '';
    if (subfolderOverride !== null) {
      subfolder = subfolderOverride;
    } else if (useSubfolder) {
      subfolder = title && title !== domain ? `${domain} - ${title}`.slice(0, 55) : domain;
    }

    const metrics = await webview.executeJavaScript(`
      (() => {
        const se = document.scrollingElement || document.documentElement || document.body;
        return {
          scrollH: Math.max(se.scrollHeight, document.body ? document.body.scrollHeight : 0),
          viewW: window.innerWidth,
          viewH: window.innerHeight
        };
      })();
    `);

    if (!metrics || metrics.viewW < 50 || metrics.viewH < 50) {
      return { ok: false, error: '网页视口太小，无法截图' };
    }

    const maxCssH = Math.min(metrics.scrollH, 16000);
    const slices = [];

    try {
      await webview.executeJavaScript('window.scrollTo(0, 0);').catch(() => {});
      await wait(320);

      const first = await window.api.captureWebviewSlice({ webContentsId: wcId });
      if (!first || !first.ok) {
        return { ok: false, error: (first && first.error) || '首屏截图失败' };
      }
      slices.push({ dataUrl: first.dataUrl, actualY: 0 });

      if (maxCssH > metrics.viewH + 5) {
        await webview.executeJavaScript(`
          (() => {
            window.__ipHiddenFixed = [];
            const vh = window.innerHeight;
            document.querySelectorAll('*').forEach(el => {
              const st = getComputedStyle(el);
              if (st.position === 'fixed' || st.position === 'sticky') {
                const r = el.getBoundingClientRect();
                if (r.height > 0 && r.height < vh * 0.45) {
                  window.__ipHiddenFixed.push({ el, vis: el.style.visibility });
                  el.style.visibility = 'hidden';
                }
              }
            });
          })();
        `).catch(() => {});

        let lastActualY = 0;
        const stepH = Math.max(100, metrics.viewH - 20);
        for (let targetY = stepH; targetY < maxCssH; targetY += stepH) {
          await webview.executeJavaScript(`window.scrollTo(0, ${targetY});`).catch(() => {});
          await wait(280);
          const actualY = await webview.executeJavaScript('window.scrollY').catch(() => -1);

          if (actualY < 0 || actualY <= lastActualY) break;
          lastActualY = actualY;

          const slice = await window.api.captureWebviewSlice({ webContentsId: wcId });
          if (slice && slice.ok) {
            slices.push({ dataUrl: slice.dataUrl, actualY });
          }
          if (actualY + metrics.viewH >= maxCssH - 2) break;
        }
      }
    } finally {
      await webview.executeJavaScript(`
        (() => {
          if (Array.isArray(window.__ipHiddenFixed)) {
            window.__ipHiddenFixed.forEach(item => { item.el.style.visibility = item.vis; });
            window.__ipHiddenFixed = [];
          }
          window.scrollTo(0, 0);
        })();
      `).catch(() => {});
    }

    const loadedImgs = [];
    for (const s of slices) {
      const imgEl = await loadImgFromDataUrl(s.dataUrl);
      loadedImgs.push({ img: imgEl, actualY: s.actualY });
    }

    const firstImg = loadedImgs[0].img;
    const scale = firstImg.naturalWidth / metrics.viewW;
    const lastSlice = loadedImgs[loadedImgs.length - 1];
    const totalPxH = Math.min(
      Math.round((lastSlice.actualY + metrics.viewH) * scale),
      24000
    );

    const canvas = document.createElement('canvas');
    canvas.width = firstImg.naturalWidth;
    canvas.height = Math.max(firstImg.naturalHeight, totalPxH);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (const item of loadedImgs) {
      ctx.drawImage(item.img, 0, Math.round(item.actualY * scale));
    }

    const outBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!outBlob) return { ok: false, error: '长图拼接导出失败' };
    const outBuf = new Uint8Array(await outBlob.arrayBuffer());

    return await window.api.saveImageFile({
      batchId: null,
      buffer: outBuf,
      saveDir,
      subfolder,
      filename: `0000_${domain}_整页长截图`,
      ext: 'png'
    });
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

document.getElementById('btnFullShot').addEventListener('click', async () => {
  statusText.textContent = '正在滚动截取整页长图并拼接...';
  const res = await takeFullPageScreenshot(null);
  if (res && res.ok) {
    statusText.textContent = `整页长截图已保存：${res.path}`;
  } else {
    statusText.textContent = `长截图失败：${(res && res.error) || '未知错误'}`;
  }
});

webview.addEventListener('console-message', (e) => {
  const msg = e.message || '';
  if (msg.startsWith('__IP_PICKED__:')) {
    try {
      const data = JSON.parse(msg.slice('__IP_PICKED__:'.length));
      if (data && data.host && data.selector) {
        customNextSelectors[data.host] = data.selector;
        saveCustomSelectors();
        batchStatus.textContent = `已记住 ${data.host} 翻页按钮`;
        statusText.textContent = `已记住翻页按钮：${data.selector}`;
      }
    } catch {}
  } else if (msg === '__IP_PICK_CANCEL__') {
    batchStatus.textContent = '已取消选择翻页按钮';
  }
});

document.getElementById('btnPickNext').addEventListener('click', async () => {
  stopAutoScroll();
  batchStatus.textContent = '请点击左侧网页上的“下一页 / >”（按 Esc 取消）';
  try {
    await webview.executeJavaScript(`
      (() => {
        if (window.__ipPickerCleanup) window.__ipPickerCleanup();
        let hovered = null, prevOutline = '';
        const toast = document.createElement('div');
        toast.textContent = '请点击网页上的“下一页 / >”按钮（按 Esc 取消）';
        toast.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#059669;color:#fff;padding:10px 20px;border-radius:8px;font-size:14px;font-weight:600;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,.3);';
        document.body.appendChild(toast);

        const buildSelector = (el) => {
          const target = el.closest('a, button, [role="button"]') || el;
          if (target.id) return '#' + CSS.escape(target.id);
          if (target.getAttribute('rel') === 'next') return target.tagName.toLowerCase() + '[rel="next"]';
          const aria = target.getAttribute('aria-label');
          if (aria) return target.tagName.toLowerCase() + '[aria-label="' + CSS.escape(aria) + '"]';
          const testId = target.getAttribute('data-testid');
          if (testId) return '[data-testid="' + CSS.escape(testId) + '"]';
          const parts = [];
          let cur = target, depth = 0;
          while (cur && cur.nodeType === 1 && cur !== document.body && depth < 6) {
            if (cur.id) { parts.unshift('#' + CSS.escape(cur.id)); break; }
            const tag = cur.tagName.toLowerCase();
            const parent = cur.parentElement;
            if (parent) {
              const same = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
              parts.unshift(same.length > 1 ? tag + ':nth-of-type(' + (same.indexOf(cur) + 1) + ')' : tag);
            } else {
              parts.unshift(tag);
            }
            cur = parent;
            depth++;
          }
          return parts.join(' > ');
        };

        const cleanup = () => {
          if (hovered) hovered.style.outline = prevOutline;
          toast.remove();
          document.removeEventListener('mouseover', onOver, true);
          document.removeEventListener('click', onClick, true);
          document.removeEventListener('keydown', onKey, true);
          window.__ipPickerCleanup = null;
        };
        window.__ipPickerCleanup = cleanup;

        const onOver = (ev) => {
          if (hovered) hovered.style.outline = prevOutline;
          hovered = ev.target;
          prevOutline = hovered.style.outline;
          hovered.style.outline = '3px solid #ef4444';
        };
        const onKey = (ev) => {
          if (ev.key === 'Escape') {
            cleanup();
            console.log('__IP_PICK_CANCEL__');
          }
        };
        const onClick = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const sel = buildSelector(ev.target);
          cleanup();
          console.log('__IP_PICKED__:' + JSON.stringify({ host: location.hostname, selector: sel }));
          const ok = document.createElement('div');
          ok.textContent = '已记住该网站翻页按钮！点“自动滚动”即可自动翻页';
          ok.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#059669;color:#fff;padding:10px 20px;border-radius:8px;font-size:14px;font-weight:600;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,.3);';
          document.body.appendChild(ok);
          setTimeout(() => ok.remove(), 2600);
        };

        document.addEventListener('mouseover', onOver, true);
        document.addEventListener('click', onClick, true);
        document.addEventListener('keydown', onKey, true);
      })();
    `);
  } catch {
    batchStatus.textContent = '请先等待左侧网页加载完成';
  }
});

document.getElementById('btnClearPickNext').addEventListener('click', () => {
  const host = getCurrentHost();
  if (host && customNextSelectors[host]) {
    delete customNextSelectors[host];
    saveCustomSelectors();
    batchStatus.textContent = `已清除 ${host} 的自定义按钮`;
  } else {
    batchStatus.textContent = '当前网站没有指定翻页按钮';
  }
});

async function tryClickLoadMore() {
  if (!document.getElementById('chkLoadMore').checked) return false;
  if (Date.now() - lastPageClickTime < 3200) return false;

  const host = getCurrentHost();
  const customSelector = (host && customNextSelectors[host]) || '';
  const extraWords = document.getElementById('loadMoreWords').value
    .split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean);
  const words = Array.from(new Set([
    ...extraWords,
    'voir plus', 'charger plus', 'suivant', 'page suivante',
    'mehr laden', 'weiter', 'successivo', 'siguiente', 'volgende'
  ]));

  try {
    const clicked = await webview.executeJavaScript(`
      (() => {
        const words = ${JSON.stringify(words)};
        const customSelector = ${JSON.stringify(customSelector)};
        const isVisible = (el) => {
          if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
          const r = el.getBoundingClientRect();
          if (r.width < 10 || r.height < 10) return false;
          const st = getComputedStyle(el);
          return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
        };
        const isInViewport = (el) => {
          const r = el.getBoundingClientRect();
          return r.bottom > 0 && r.top < window.innerHeight + 350;
        };
        const fire = (el) => {
          if (!el) return false;
          const last = Number(el.dataset.__ipClicked || 0);
          if (Date.now() - last < 3500) return false;
          el.dataset.__ipClicked = String(Date.now());
          try { el.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch {}
          const rect = el.getBoundingClientRect();
          const opts = { bubbles: true, cancelable: true, view: window, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
          try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch {}
          try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
          try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch {}
          try { el.dispatchEvent(new MouseEvent('click', opts)); } catch {}
          try { el.click(); } catch {}
          return true;
        };

        const docH = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
        const nearBottom = (window.innerHeight + window.scrollY) >= (docH - 2200);

        if (customSelector && (nearBottom || window.scrollY > 350)) {
          const el = document.querySelector(customSelector);
          if (el && isVisible(el) && fire(el)) return '指定按钮';
        }

        const allBtns = Array.from(document.querySelectorAll('button, a, [role="button"]'));
        const loadMoreOnly = ['加载更多', '查看更多', 'load more', 'show more', 'mostra di più', 'voir plus', 'charger plus', 'mehr laden'];
        for (const el of allBtns) {
          if (!isVisible(el) || !isInViewport(el)) continue;
          const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
          if (txt && txt.length <= 35 && loadMoreOnly.some(w => txt.includes(w)) && fire(el)) return 'load-more';
        }

        if (!nearBottom && window.scrollY < 500) return false;

        const attrSelectors = [
          'a[rel="next"]', 'link[rel="next"]',
          '[aria-label*="next" i]', '[aria-label*="suivant" i]', '[aria-label*="weiter" i]', '[aria-label*="下一页" i]',
          '[title*="next" i]', '[title*="suivant" i]', '[data-testid*="next" i]',
          '.next a, a.next, button.next, li.next > a, [class*="pagination" i] [class*="next" i], [class*="pager" i] [class*="next" i], [class*="arrow-right" i], [class*="chevron-right" i]'
        ];
        for (const sel of attrSelectors) {
          const el = document.querySelector(sel);
          if (!el) continue;
          if (el.tagName === 'LINK' && el.href) { location.href = el.href; return 'link-next'; }
          const target = el.closest('a, button, [role="button"]') || el;
          if (isVisible(target) && (nearBottom || isInViewport(target)) && fire(target)) return 'attr-next';
        }

        for (const el of allBtns) {
          if (!isVisible(el) || !(nearBottom || isInViewport(el))) continue;
          const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
          if (!txt || txt.length > 25) continue;
          if (['>', '›', '»', '→', 'next', 'suivant'].includes(txt) || words.some(w => txt === w)) {
            if (fire(el)) return 'text-next';
          }
        }

        const numEls = Array.from(document.querySelectorAll('a, button, li, span')).filter(el => {
          if (!isVisible(el) || el.children.length > 1) return false;
          const t = (el.innerText || el.textContent || '').trim();
          return /^\\d{1,4}$/.test(t) && (nearBottom || isInViewport(el));
        });
        const groups = new Map();
        for (const el of numEls) {
          const p = el.parentElement;
          if (!p) continue;
          const key = (p.tagName === 'LI' && p.parentElement) ? p.parentElement : p;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(el);
        }
        for (const [, items] of groups.entries()) {
          const uniq = Array.from(new Set(items.map(el => parseInt((el.innerText || '').trim(), 10)))).sort((a, b) => a - b);
          if (uniq.length < 3) continue;
          let hasConsecutive = false;
          for (let i = 1; i < uniq.length; i++) if (uniq[i] === uniq[i - 1] + 1) hasConsecutive = true;
          if (!hasConsecutive) continue;

          let activeNum = null;
          for (const el of items) {
            const cls = ((el.className || '') + ' ' + (el.parentElement?.className || '')).toString().toLowerCase();
            const aria = el.getAttribute('aria-current') || el.parentElement?.getAttribute('aria-current') || '';
            if (/active|current|selected|is-current/.test(cls) || aria === 'page' || el.disabled) {
              activeNum = parseInt((el.innerText || '').trim(), 10);
              break;
            }
          }
          if (activeNum === null) {
            const bgCount = {};
            items.forEach(el => { const bg = getComputedStyle(el).backgroundColor; bgCount[bg] = (bgCount[bg] || 0) + 1; });
            const unique = items.find(el => {
              const bg = getComputedStyle(el).backgroundColor;
              return bgCount[bg] === 1 && bg !== 'rgba(0, 0, 0, 0)';
            });
            if (unique) activeNum = parseInt((unique.innerText || '').trim(), 10);
          }
          if (activeNum !== null) {
            const nextEl = items.find(el => parseInt((el.innerText || '').trim(), 10) === activeNum + 1);
            if (nextEl && fire(nextEl.closest('a, button, [role="button"]') || nextEl)) return 'page-' + (activeNum + 1);
          }
        }
        return false;
      })();
    `);

    if (clicked) {
      lastPageClickTime = Date.now();
      batchStatus.textContent = `已自动翻页 (${clicked})`;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function convertViaCanvas(uint8, srcMime, targetFmt, quality) {
  const blob = new Blob([uint8], { type: srcMime || 'image/png' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = blobUrl;
    });
    const w = img.naturalWidth || 1000;
    const h = img.naturalHeight || 1000;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (targetFmt === 'jpg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(img, 0, 0, w, h);
    const outMime = targetFmt === 'jpg' ? 'image/jpeg' : (targetFmt === 'webp' ? 'image/webp' : 'image/png');
    const outBlob = await new Promise(resolve => canvas.toBlob(resolve, outMime, quality));
    if (!outBlob) throw new Error('Canvas 导出失败');
    return new Uint8Array(await outBlob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

async function downloadBatch(items, customSubfolderOverride = null) {
  if (!items.length || dlRunning) return { done: 0, dup: 0, fail: 0 };
  const batchId = 'b_' + Date.now();
  const targetFmt = document.getElementById('outputFormat').value;
  const quality = Math.min(1, Math.max(0.4, (Number(document.getElementById('outputQuality').value) || 92) / 100));
  const dedupMd5 = document.getElementById('chkDedupMd5').checked;
  const useSubfolder = document.getElementById('chkSubfolder').checked;
  const limit = getDlConcurrency();

  await window.api.beginBatch(batchId);
  dlRunning = true;
  dlAbort = false;
  btnSaveAll.textContent = '停止下载';
  btnSaveAll.className = 'danger';
  progressWrap.style.display = 'block';
  progressBar.style.width = '0%';

  let done = 0, dup = 0, fail = 0;
  let lastError = '';
  let cursor = 0;

  const worker = async () => {
    while (cursor < items.length && !dlAbort) {
      const idx = cursor++;
      const item = items[idx];
      let subfolder = '';
      if (customSubfolderOverride !== null) {
        subfolder = customSubfolderOverride;
      } else if (useSubfolder) {
        subfolder = makeFolderLabel(item);
      }

      const directSave = targetFmt === 'orig'
        || item.isVideo
        || VIDEO_EXTS.has(item.ext)
        || item.ext === 'gif'
        || item.ext === 'svg'
        || item.ext === targetFmt;

      try {
        if (directSave) {
          const res = await window.api.downloadAndSaveDirect({
            url: item.url,
            fallbackUrl: item.fallbackUrl,
            referer: item.referer,
            batchId,
            dedupMd5,
            saveDir,
            subfolder,
            filename: formatName(item, idx + 1)
          });
          if (!res || !res.ok) {
            fail++;
            lastError = (res && res.error) || 'download failed';
          } else if (res.duplicate) {
            dup++;
          } else {
            done++;
          }
        } else {
          const fetched = await window.api.fetchImageRaw({
            url: item.url,
            fallbackUrl: item.fallbackUrl,
            referer: item.referer,
            batchId,
            dedupMd5
          });
          if (!fetched.ok) {
            fail++;
            lastError = fetched.error || 'fetch failed';
          } else if (fetched.duplicate) {
            dup++;
          } else {
            let outBuf = fetched.buffer;
            let outExt = fetched.ext;
            if (!VIDEO_EXTS.has(fetched.ext) && fetched.ext !== 'gif' && fetched.ext !== 'svg' && targetFmt !== fetched.ext) {
              try {
                outBuf = await convertViaCanvas(fetched.buffer, fetched.mime, targetFmt, quality);
                outExt = targetFmt;
              } catch {}
            }
            const saveRes = await window.api.saveImageFile({
              batchId,
              buffer: outBuf,
              saveDir,
              subfolder,
              filename: formatName(item, idx + 1),
              ext: outExt
            });
            if (saveRes && saveRes.ok === false) {
              fail++;
              lastError = saveRes.error || 'save failed';
            } else {
              done++;
            }
          }
        }
      } catch (err) {
        fail++;
        lastError = err.message || String(err);
      }

      const processed = done + dup + fail;
      progressBar.style.width = `${Math.round((processed / items.length) * 100)}%`;
      const errTip = lastError ? ` | 原因: ${lastError}` : '';
      statusText.textContent = `并发 ${limit} | 进度 ${processed}/${items.length}（成功 ${done}，去重 ${dup}，失败 ${fail}${errTip}）`;

      const delayMs = getDlDelayMs();
      if (delayMs > 0 && !dlAbort) await wait(delayMs);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  await window.api.endBatch(batchId);
  dlRunning = false;
  updateCounters();
  const errTip = lastError ? ` | 最后报错: ${lastError}` : '';
  const tag = dlAbort ? '已停止' : '完成';
  statusText.textContent = `${tag}！成功 ${done} 个，去重跳过 ${dup} 个，失败 ${fail} 个${errTip}`;
  return { done, dup, fail };
}

function stopAutoScroll() {
  autoScrolling = false;
  if (scrollTimer) {
    clearTimeout(scrollTimer);
    scrollTimer = null;
  }
  btnAutoScroll.textContent = '自动滚动';
  btnAutoScroll.className = 'primary';
}

async function autoScrollTick() {
  if (!autoScrolling) return;
  let turned = false;
  try {
    const step = getScrollStepPx();
    await webview.executeJavaScript(`window.scrollBy(0, ${step});`);
    await scanDomImages(false);
    turned = await tryClickLoadMore();
  } catch {}
  if (autoScrolling) {
    const nextDelay = turned ? Math.max(3000, getScrollIntervalMs()) : getScrollIntervalMs();
    scrollTimer = setTimeout(autoScrollTick, nextDelay);
  }
}

btnAutoScroll.addEventListener('click', () => {
  if (batchRunning) {
    batchAbort = true;
    batchStatus.textContent = '正在停止批量...';
    return;
  }
  if (autoScrolling) {
    stopAutoScroll();
    return;
  }
  autoScrolling = true;
  btnAutoScroll.textContent = '停止滚动';
  btnAutoScroll.className = 'danger';
  autoScrollTick();
});

function loadUrlAndWait(url, timeoutMs = 22000) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (ok = true) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      webview.removeEventListener('did-finish-load', onLoad);
      webview.removeEventListener('did-fail-load', onFail);
      webview.removeEventListener('render-process-gone', onGone);
      resolve(ok);
    };
    const onLoad = () => finish(true);
    const onFail = (e) => {
      if (e && e.isMainFrame && e.errorCode !== -3) finish(false);
    };
    const onGone = () => finish(false);

    webview.addEventListener('did-finish-load', onLoad);
    webview.addEventListener('did-fail-load', onFail);
    webview.addEventListener('render-process-gone', onGone);
    timer = setTimeout(() => finish(true), timeoutMs);
    try {
      webview.loadURL(url);
    } catch {
      finish(false);
    }
  });
}

function clearMediaList() {
  imagesMap.clear();
  renderedKeys.clear();
  selectedSource = 'all';
  currentPage = 1;
  renderCurrentPage();
}

// ========== 链接总池子：先关广告 -> 下滑加载整页 -> 下载全部媒体 -> 滚动拼接整页长图 -> 下一站 ==========
btnPoolStart.addEventListener('click', async () => {
  if (poolRunning) {
    poolAbort = true;
    dlAbort = true;
    poolStatusEl.textContent = '正在停止总池任务...';
    return;
  }

  let queue = parsePoolLines(poolUrlsInput.value);
  if (!queue.length) {
    poolStatusEl.textContent = '请先粘贴官网链接到总池子中';
    return;
  }

  stopAutoScroll();
  if (batchRunning) batchAbort = true;

  poolRunning = true;
  poolAbort = false;
  btnPoolStart.textContent = '停止总池任务';
  btnPoolStart.className = 'danger';
  await window.api.setKeepAwake(true);

  const totalAtStart = queue.length;
  let processedSites = 0;
  let totalFilesSaved = 0;
  let seqNum = Math.max(1, Number(poolSeqInput.value) || 1);

  try {
    while (queue.length > 0 && !poolAbort) {
      const targetUrl = queue[0];
      const domain = getDomain(targetUrl);
      const folderName = `${String(seqNum).padStart(4, '0')}_${domain}`;
      const scrollSteps = Math.max(0, Math.min(100, Number(poolScrollStepsEl.value) || 0));
      const waitMs = Math.max(1, Math.min(30, Number(poolWaitSecEl.value) || 3)) * 1000;

      if (poolClearPerSiteEl.checked) {
        clearMediaList();
      }

      poolStatusEl.textContent = `[${processedSites + 1}/${totalAtStart}] 加载 ${domain} → ${folderName}`;
      const loadOk = await loadUrlAndWait(targetUrl, 22000);
      if (poolAbort) break;

      if (!loadOk) {
        poolStatusEl.textContent = `[${processedSites + 1}/${totalAtStart}] 跳过无法打开的网址: ${domain}`;
      } else {
        await wait(waitMs);
        if (poolAbort) break;

        await closeInPageAdsAndModals(false);
        await scanDomImages(true);

        let lastHeight = 0;
        let stall = 0;
        for (let step = 0; step < scrollSteps; step++) {
          if (poolAbort) break;
          poolStatusEl.textContent = `[${processedSites + 1}/${totalAtStart}] ${domain} 下滑加载整页 ${step + 1}/${scrollSteps} (已抓 ${imagesMap.size})`;
          const scrollInfo = await webview.executeJavaScript(`
            (() => {
              window.scrollBy(0, ${getScrollStepPx()});
              const h = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
              const atBottom = (window.scrollY + window.innerHeight) >= (h - 30);
              return { h, atBottom };
            })();
          `).catch(() => ({ h: 0, atBottom: false }));

          await wait(getScrollIntervalMs());
          await closeInPageAdsAndModals(false);
          await scanDomImages(false);

          if (scrollInfo.atBottom && scrollInfo.h === lastHeight) {
            stall++;
            if (stall >= 2) break;
          } else {
            stall = 0;
            lastHeight = scrollInfo.h;
          }
        }

        if (!poolAbort) {
          await wait(1200);
          await closeInPageAdsAndModals(false);
          await scanDomImages(true);
        }

        const targets = getVisibleSorted().filter(i => i.selected);
        if (targets.length > 0 && !poolAbort) {
          poolStatusEl.textContent = `[${processedSites + 1}/${totalAtStart}] 正在下载 ${folderName} (${targets.length} 个媒体)...`;
          const dlRes = await downloadBatch(targets, folderName);
          totalFilesSaved += dlRes.done;
        }

        if (!poolAbort && poolFullScreenshotEl.checked) {
          poolStatusEl.textContent = `[${processedSites + 1}/${totalAtStart}] 正在滚动拼接整页长图...`;
          await closeInPageAdsAndModals(false);
          const shotRes = await takeFullPageScreenshot(folderName);
          if (shotRes && shotRes.ok) {
            totalFilesSaved += 1;
          }
        }
      }

      if (poolAbort) break;

      queue.shift();
      seqNum++;
      processedSites++;
      poolSeqInput.value = seqNum;
      poolUrlsInput.value = queue.join('\n');
      savePoolState();

      if (processedSites % 25 === 0) {
        await window.api.clearBrowserCache();
      }
    }
  } finally {
    await window.api.setKeepAwake(false);
  }

  if (poolClearPerSiteEl.checked && !poolAbort) {
    clearMediaList();
  }

  poolRunning = false;
  btnPoolStart.textContent = '开始总池自动下载';
  btnPoolStart.className = 'primary';
  poolStatusEl.textContent = poolAbort
    ? `已暂停！本次完成 ${processedSites} 站（共保存 ${totalFilesSaved} 个），剩余 ${queue.length} 站`
    : `总池全部完成！共 ${processedSites} 个网站，累计保存 ${totalFilesSaved} 个文件（含长截图）`;
});

// ========== 批量 URL 仅滚动抓取 ==========
document.getElementById('btnOpenBatch').addEventListener('click', () => document.getElementById('batchModal').classList.add('open'));
document.getElementById('btnCloseBatch').addEventListener('click', () => document.getElementById('batchModal').classList.remove('open'));
document.getElementById('btnStartBatch').addEventListener('click', async () => {
  const urls = document.getElementById('batchUrlsInput').value
    .split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    .map(u => /^https?:\/\//i.test(u) ? u : 'https://' + u);
  if (!urls.length) return;

  const maxSteps = Number(document.getElementById('batchMaxSteps').value) || 18;
  const waitMs = (Number(document.getElementById('batchWaitSec').value) || 3) * 1000;

  document.getElementById('batchModal').classList.remove('open');
  stopAutoScroll();
  batchRunning = true;
  batchAbort = false;
  btnAutoScroll.textContent = '停止批量';
  btnAutoScroll.className = 'danger';

  for (let i = 0; i < urls.length; i++) {
    if (batchAbort) break;
    batchStatus.textContent = `批量 ${i + 1}/${urls.length}：加载中...`;
    await loadUrlAndWait(urls[i]);
    await wait(waitMs);
    await closeInPageAdsAndModals(false);
    await scanDomImages(true);

    let lastHeight = 0, stall = 0;
    for (let step = 0; step < maxSteps; step++) {
      if (batchAbort) break;
      batchStatus.textContent = `批量 ${i + 1}/${urls.length}：滚动 ${step + 1}/${maxSteps}`;
      await webview.executeJavaScript(`window.scrollBy(0, ${getScrollStepPx()});`).catch(() => {});
      await wait(getScrollIntervalMs());
      await scanDomImages(false);
      const clicked = await tryClickLoadMore();
      if (clicked) { stall = 0; await wait(Math.max(2500, getScrollIntervalMs())); continue; }
      const h = await webview.executeJavaScript('document.body.scrollHeight').catch(() => 0);
      if (h === lastHeight) { stall++; if (stall >= 3) break; } else { stall = 0; lastHeight = h; }
    }
  }

  batchRunning = false;
  btnAutoScroll.textContent = '自动滚动';
  btnAutoScroll.className = 'primary';
  batchStatus.textContent = batchAbort ? '批量已停止' : `批量完成（共 ${urls.length} 页）`;
});

window.api.onImageDetected((d) => addImage(d, false));

window.api.onExternalImages((payload) => {
  const list = Array.isArray(payload.images) ? payload.images : [];
  const ref = cleanPageUrl(payload.url || '');
  const title = (payload.title || '').trim().slice(0, 50);
  if (ref && title) urlTitleCache.set(ref, title);
  list.forEach((item) => addImage({ ...item, referer: ref, pageTitle: title }, true));
  const key = makeSourceKey(getDomain(ref), title);
  selectedSource = key;
  currentPage = 1;
  statusText.textContent = `已从真 Chrome 导入 ${list.length} 个媒体（已自动切到该页面分组）`;
  renderCurrentPage();
});

btnPrevPage.addEventListener('click', () => {
  if (currentPage > 1) { currentPage--; renderCurrentPage(); }
});
btnNextPage.addEventListener('click', () => {
  const totalPages = Math.max(1, Math.ceil(getVisibleSorted().length / PAGE_SIZE));
  if (currentPage < totalPages) { currentPage++; renderCurrentPage(); }
});

document.getElementById('btnGo').addEventListener('click', () => {
  let u = urlInput.value.trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  webview.loadURL(u);
});
urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('btnGo').click(); });
document.getElementById('btnBack').addEventListener('click', () => webview.goBack());
document.getElementById('btnForward').addEventListener('click', () => webview.goForward());
document.getElementById('btnReload').addEventListener('click', () => webview.reload());
document.getElementById('btnClear').addEventListener('click', clearMediaList);
document.getElementById('btnScanNow').addEventListener('click', () => scanDomImages(true));

webview.addEventListener('did-navigate', (e) => { urlInput.value = e.url; updatePickStatus(); });
webview.addEventListener('did-finish-load', async () => {
  const curUrl = cleanPageUrl(webview.getURL());
  const curTitle = safePageTitle();
  if (curUrl && curTitle) urlTitleCache.set(curUrl, curTitle);
  updatePickStatus();
  if (!poolRunning) {
    await closeInPageAdsAndModals(false);
  }
  scanDomImages(true);
});

document.getElementById('btnSelectAll').addEventListener('click', () => {
  const vis = getVisibleSorted();
  const allOn = vis.every(i => i.selected);
  vis.forEach(i => { i.selected = !allOn; });
  renderCurrentPage();
});
document.getElementById('btnInvertSel').addEventListener('click', () => {
  getVisibleSorted().forEach(i => { i.selected = !i.selected; });
  renderCurrentPage();
});

document.getElementById('btnChangeDir').addEventListener('click', async () => {
  const p = await window.api.selectFolder();
  if (p) { saveDir = p; saveDirInput.value = p; }
});
document.getElementById('btnOpenDir').addEventListener('click', () => window.api.openFolder(saveDir));
btnSaveAll.addEventListener('click', () => {
  if (dlRunning) {
    dlAbort = true;
    statusText.textContent = '正在停止下载...';
    return;
  }
  const targets = getVisibleSorted().filter(i => i.selected);
  downloadBatch(targets);
});

const filterModal = document.getElementById('filterModal');
document.getElementById('btnOpenFilter').addEventListener('click', () => filterModal.classList.add('open'));
document.getElementById('btnCloseFilter').addEventListener('click', () => filterModal.classList.remove('open'));
document.getElementById('btnPreset200').addEventListener('click', () => {
  document.getElementById('minW').value = 200; document.getElementById('minH').value = 200;
});
document.getElementById('btnPreset500').addEventListener('click', () => {
  document.getElementById('minW').value = 500; document.getElementById('minH').value = 500;
});
document.getElementById('btnResetFilter').addEventListener('click', () => {
  document.querySelectorAll('.f-ext').forEach(c => c.checked = true);
  document.getElementById('minW').value = 0; document.getElementById('maxW').value = 99999;
  document.getElementById('minH').value = 0; document.getElementById('maxH').value = 99999;
  document.getElementById('kwInclude').value = '';
  document.getElementById('kwExclude').value = '';
  document.getElementById('sortBy').value = 'order';
});
document.getElementById('btnApplyFilter').addEventListener('click', () => {
  filterState = {
    exts: new Set(Array.from(document.querySelectorAll('.f-ext:checked')).map(c => c.value)),
    minW: Number(document.getElementById('minW').value) || 0,
    maxW: Number(document.getElementById('maxW').value) || 99999,
    minH: Number(document.getElementById('minH').value) || 0,
    maxH: Number(document.getElementById('maxH').value) || 99999,
    include: document.getElementById('kwInclude').value.split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean),
    exclude: document.getElementById('kwExclude').value.split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean),
    sortBy: document.getElementById('sortBy').value
  };
  currentPage = 1;
  filterModal.classList.remove('open');
  renderCurrentPage();
});

document.getElementById('lightbox').addEventListener('click', (e) => {
  if (e.target.id === 'lightboxVideo') return;
  const lbVid = document.getElementById('lightboxVideo');
  lbVid.pause();
  lbVid.src = '';
  document.getElementById('lightbox').classList.remove('open');
});
