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
const WATCH_STORE_KEY = 'ipWatchRulesV1';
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

let watchRules = {};
try {
  watchRules = JSON.parse(localStorage.getItem(WATCH_STORE_KEY) || '{}') || {};
} catch {
  watchRules = {};
}

let watchTimer = null;
let watchWasVisible = false;
let watchPending = false;
let watchCycleId = 0;
let lastWatchTriggerTime = 0;
let lastWatchHost = '';

const chkWatchEnable = document.getElementById('chkWatchEnable');
const watchStatusEl = document.getElementById('watchStatus');
const watchSelectorInput = document.getElementById('watchSelectorInput');
const watchTimingMode = document.getElementById('watchTimingMode');
const watchDelayMs = document.getElementById('watchDelayMs');
const watchClickCount = document.getElementById('watchClickCount');
const watchClickGapMs = document.getElementById('watchClickGapMs');
const watchTargetType = document.getElementById('watchTargetType');
const watchTargetInput = document.getElementById('watchTargetInput');
const watchTargetXyWrap = document.getElementById('watchTargetXyWrap');
const watchTargetX = document.getElementById('watchTargetX');
const watchTargetY = document.getElementById('watchTargetY');
const btnPickWatch = document.getElementById('btnPickWatch');
const btnClearWatch = document.getElementById('btnClearWatch');
const btnPickTarget = document.getElementById('btnPickTarget');
const btnTestWatchClick = document.getElementById('btnTestWatchClick');
const chkNativeLoop = document.getElementById('chkNativeLoop');
const nativeLoopMs = document.getElementById('nativeLoopMs');
let nativeLoopTimer = null;
let nativeLoopBusy = false;

function getCurrentHost(urlStr) {
  try { return new URL(urlStr || webview.getURL()).hostname; } catch { return ''; }
}

function saveWatchRules() {
  try { localStorage.setItem(WATCH_STORE_KEY, JSON.stringify(watchRules)); } catch {}
}

function syncWatchTargetUi() {
  const val = watchTargetType.value;
  const isCustomSel = val === 'app:custom' || val === 'page:custom';
  const isXyMode = ['page:xy', 'app:xy', 'page:native_xy', 'app:native_xy', 'page:os_xy', 'app:os_xy'].includes(val);

  watchTargetInput.style.display = isCustomSel ? '' : 'none';
  watchTargetXyWrap.style.display = isXyMode ? 'flex' : 'none';
  btnPickTarget.style.display = (isCustomSel || isXyMode) ? '' : 'none';
  btnPickTarget.textContent = isXyMode ? '获取坐标' : '点选目标';
  watchTargetInput.placeholder = val === 'app:custom'
    ? '软件内元素选择器 (如 #btnSaveAll)'
    : '网页普通按钮选择器 (不点监测框)';
}

function updateWatchStatusText() {
  if (!chkWatchEnable.checked) {
    watchStatusEl.textContent = '未开启';
    watchStatusEl.style.color = '#6b7280';
    return;
  }
  const sel = watchSelectorInput.value.trim();
  if (!sel) {
    watchStatusEl.textContent = '请先填写或点选监测元素';
    watchStatusEl.style.color = '#d97706';
    return;
  }
  watchStatusEl.textContent = '监测中：等待目标出现...';
  watchStatusEl.style.color = '#059669';
}

function saveCurrentHostWatchRule() {
  const host = getCurrentHost();
  if (!host) return;
  watchRules[host] = {
    enabled: chkWatchEnable.checked,
    watchSelector: watchSelectorInput.value.trim(),
    timingMode: watchTimingMode.value,
    delayMs: watchDelayMs.value,
    clickCount: watchClickCount.value,
    clickGapMs: watchClickGapMs.value,
    targetType: watchTargetType.value,
    targetSelector: watchTargetInput.value.trim(),
    targetX: watchTargetX.value,
    targetY: watchTargetY.value
  };
  saveWatchRules();
  updateWatchStatusText();
}

function loadCurrentHostWatchRule(urlStr, forceReload = false) {
  const host = getCurrentHost(urlStr);
  if (!host) return;
  if (!forceReload && host === lastWatchHost) return;
  lastWatchHost = host;

  const rule = watchRules[host];
  if (rule) {
    chkWatchEnable.checked = Boolean(rule.enabled);
    watchSelectorInput.value = rule.watchSelector || '';
    watchTimingMode.value = rule.timingMode || 'delay';
    watchDelayMs.value = rule.delayMs ?? 0;
    watchClickCount.value = rule.clickCount ?? 1;
    watchClickGapMs.value = rule.clickGapMs ?? 250;
    watchTargetType.value = rule.targetType || 'app:native_xy';
    watchTargetInput.value = rule.targetSelector || '';
    watchTargetX.value = rule.targetX ?? '';
    watchTargetY.value = rule.targetY ?? '';
  } else {
    chkWatchEnable.checked = false;
    watchSelectorInput.value = '';
    watchTimingMode.value = 'delay';
    watchDelayMs.value = 0;
    watchClickCount.value = 1;
    watchClickGapMs.value = 250;
    watchTargetType.value = 'app:native_xy';
    watchTargetInput.value = '';
    watchTargetX.value = '';
    watchTargetY.value = '';
  }
  syncWatchTargetUi();
  updateWatchStatusText();
  restartBackgroundWatch();
}

function showAppClickRing(x, y) {
  const wrap = document.createElement('div');
  wrap.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:36px;height:36px;border:3px solid #ef4444;border-radius:50%;background:rgba(239,68,68,.22);transform:translate(-50%,-50%);pointer-events:none;z-index:2147483647;box-shadow:0 0 10px rgba(239,68,68,.8);`;
  const dot = document.createElement('div');
  dot.style.cssText = 'position:absolute;left:50%;top:50%;width:7px;height:7px;background:#ef4444;border-radius:50%;transform:translate(-50%,-50%);';
  wrap.appendChild(dot);
  document.body.appendChild(wrap);
  wrap.animate([
    { transform: 'translate(-50%,-50%) scale(0.7)', opacity: 1 },
    { transform: 'translate(-50%,-50%) scale(1.6)', opacity: 0 }
  ], { duration: 1400, easing: 'ease-out', fill: 'forwards' });
  setTimeout(() => wrap.remove(), 1450);
}

let filterState = {
  exts: new Set(['jpg', 'png', 'webp', 'gif', 'svg', 'avif']),
  minW: 0, maxW: 99999,
  minH: 0, maxH: 99999,
  include: [], exclude: [],
  sortBy: 'order'
};

(async () => {
  saveDir = await window.api.getDefaultDir();
  saveDirInput.value = saveDir;
  updateRenamePreview();
  updateCounters();
  syncWatchTargetUi();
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
  const v = el ? Number(el.value) : 16;
  return Number.isFinite(v) && v >= 1 ? Math.min(Math.round(v), 50) : 16;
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

function tryUpgradeUrl(rawUrl) {
  if (!document.getElementById('chkUpgradeOrig').checked) return rawUrl;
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
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  if (mime.includes('svg')) return 'svg';
  if (mime.includes('avif')) return 'avif';
  const m = String(url).split('?')[0].match(/\.(jpg|jpeg|png|webp|gif|svg|avif|bmp)/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

function getBaseFilename(url) {
  try {
    const seg = new URL(url).pathname.split('/').pop() || 'image';
    return decodeURIComponent(seg).replace(/\.[^.]+$/, '') || 'image';
  } catch {
    return 'image';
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
  if (img.width > 0 && (img.width < filterState.minW || img.width > filterState.maxW)) return false;
  if (img.height > 0 && (img.height < filterState.minH || img.height > filterState.maxH)) return false;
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

function createCardElement(img) {
  const card = document.createElement('div');
  card.className = `card${img.selected ? ' selected' : ''}`;
  card.dataset.key = img.url;
  const dim = img.width && img.height ? `${img.width}x${img.height}` : '...';
  const tip = `来源: ${makeFolderLabel(img)}\n页面: ${img.sourceUrl || img.referer}\n图片: ${img.url}`;

  card.innerHTML = `
    <input type="checkbox" class="card-check" ${img.selected ? 'checked' : ''} />
    <span class="card-badge">${dim}</span>
    <span class="card-ext">${img.ext}</span>
    <img src="${img.fallbackUrl}" loading="lazy" title="${tip.replace(/"/g, '&quot;')}" />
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

  const elImg = card.querySelector('img');
  const badge = card.querySelector('.card-badge');
  elImg.addEventListener('load', () => {
    if (!img.width && elImg.naturalWidth) {
      img.width = elImg.naturalWidth;
      img.height = elImg.naturalHeight;
      badge.textContent = `${img.width}x${img.height}`;
    }
  });
  elImg.addEventListener('click', () => {
    document.getElementById('lightboxImg').src = img.url;
    document.getElementById('lightbox').classList.add('open');
  });

  card.querySelector('.btn-copy-one').addEventListener('click', async () => {
    await window.api.copyText(img.url);
    statusText.textContent = '已复制图片链接';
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
  pageInfo.textContent = `列表显示：第 ${currentPage} / ${totalPages} 页（每页 ${PAGE_SIZE} 张）`;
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
  const fallbackUrl = raw.url;
  const key = tryUpgradeUrl(fallbackUrl);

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
    ext: getExt(key, raw.mime || ''),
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
          if (u && u.startsWith('http')) out.push({ url: u, width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
        });

        document.querySelectorAll('picture source[srcset]').forEach(s => {
          const u = toAbs(bestSrcset(s.getAttribute('srcset')));
          if (u && u.startsWith('http')) out.push({ url: u, width: 0, height: 0 });
        });

        if (${includeBg ? 'true' : 'false'}) {
          const nodes = document.querySelectorAll('div, section, header, a, figure');
          for (let i = 0; i < Math.min(nodes.length, 1500); i++) {
            const bg = getComputedStyle(nodes[i]).backgroundImage;
            if (bg && bg !== 'none') {
              const m = bg.match(/url\\(["']?([^"')]+)["']?\\)/);
              if (m && m[1]) {
                const u = toAbs(m[1]);
                if (u && u.startsWith('http')) out.push({ url: u, width: 0, height: 0 });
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

async function injectWebviewPicker(pickMode) {
  let tipText = '请点击网页上要【后台监测】的元素（按 Esc 取消）';
  if (pickMode === 'target') {
    tipText = '请点击网页上出现后要【联动点击】的普通按钮（按 Esc 取消）';
  } else if (pickMode === 'page_xy') {
    tipText = '请在左侧网页上点击要记录的坐标位置（实时显示 X/Y，按 Esc 取消）';
  }

  watchStatusEl.textContent = tipText;
  watchStatusEl.style.color = '#d97706';
  try {
    await webview.executeJavaScript(`
      (() => {
        if (window.__ipPickerCleanup) window.__ipPickerCleanup();
        let hovered = null, prevOutline = '';
        const pickMode = ${JSON.stringify(pickMode)};
        const toast = document.createElement('div');
        toast.textContent = ${JSON.stringify(tipText)};
        toast.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#4f46e5;color:#fff;padding:10px 18px;border-radius:8px;font-size:13px;font-weight:600;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,.3);pointer-events:none;';
        document.body.appendChild(toast);

        const buildSelector = (el) => {
          const target = pickMode === 'target' ? (el.closest('a, button, [role="button"]') || el) : el;
          if (target.id) return '#' + CSS.escape(target.id);
          const testId = target.getAttribute('data-testid');
          if (testId) return '[data-testid="' + CSS.escape(testId) + '"]';
          const aria = target.getAttribute('aria-label');
          if (aria) return target.tagName.toLowerCase() + '[aria-label="' + CSS.escape(aria) + '"]';
          if (target.tagName === 'IFRAME' && target.getAttribute('src')) {
            try {
              const u = new URL(target.src, location.href);
              return 'iframe[src*="' + CSS.escape(u.hostname) + '"]';
            } catch {}
          }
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
          document.removeEventListener('mousemove', onMove, true);
          document.removeEventListener('mouseover', onOver, true);
          document.removeEventListener('click', onClick, true);
          document.removeEventListener('keydown', onKey, true);
          window.__ipPickerCleanup = null;
        };
        window.__ipPickerCleanup = cleanup;

        const onMove = (ev) => {
          if (pickMode === 'page_xy') {
            toast.textContent = '当前网页坐标 X: ' + Math.round(ev.clientX) + ' , Y: ' + Math.round(ev.clientY) + ' （点击确定，Esc 取消）';
          }
        };
        const onOver = (ev) => {
          if (pickMode === 'page_xy') return;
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
          const x = Math.round(ev.clientX);
          const y = Math.round(ev.clientY);
          const sel = pickMode === 'page_xy' ? '' : buildSelector(ev.target);
          cleanup();
          console.log('__IP_PICKED__:' + JSON.stringify({ mode: pickMode, host: location.hostname, selector: sel, x, y }));
        };

        document.addEventListener('mousemove', onMove, true);
        document.addEventListener('mouseover', onOver, true);
        document.addEventListener('click', onClick, true);
        document.addEventListener('keydown', onKey, true);
      })();
    `);
  } catch {
    watchStatusEl.textContent = '请先等待左侧网页加载完成';
    watchStatusEl.style.color = '#dc2626';
  }
}

function startAppPicker(isXyMode) {
  let hovered = null, prevOutline = '';
  let overlay = null, tipBanner = null;

  if (isXyMode) {
    webview.style.pointerEvents = 'none';
    overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483645;cursor:crosshair;background:rgba(79,70,229,0.03);';
    tipBanner = document.createElement('div');
    tipBanner.textContent = '全窗口取点模式：请移动并点击窗口任意位置（含左侧网页，Esc 取消）';
    tipBanner.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);background:#4f46e5;color:#fff;padding:8px 16px;border-radius:8px;font-size:13px;font-weight:600;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,.3);pointer-events:none;';
    document.body.appendChild(overlay);
    document.body.appendChild(tipBanner);
    watchStatusEl.textContent = '请在窗口任意位置点击获取坐标（Esc 取消）';
  } else {
    watchStatusEl.textContent = '请在软件界面点击一个按钮或元素（按 Esc 取消）';
  }
  watchStatusEl.style.color = '#d97706';

  const buildAppSelector = (el) => {
    const target = el.closest('button, a, input, select, [id]') || el;
    if (target.id) return '#' + CSS.escape(target.id);
    const parts = [];
    let cur = target, depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && depth < 5) {
      if (cur.id) { parts.unshift('#' + CSS.escape(cur.id)); break; }
      const tag = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
        parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(cur) + 1})` : tag);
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
    if (overlay) overlay.remove();
    if (tipBanner) tipBanner.remove();
    webview.style.pointerEvents = '';
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mouseover', onOver, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onMove = (ev) => {
    if (isXyMode && tipBanner) {
      const x = Math.round(ev.clientX);
      const y = Math.round(ev.clientY);
      tipBanner.textContent = `全窗口坐标 X: ${x} , Y: ${y}（点击确定，Esc 取消）`;
      watchStatusEl.textContent = `窗口坐标 X: ${x}, Y: ${y}`;
    }
  };
  const onOver = (ev) => {
    if (isXyMode || ev.target === webview) return;
    if (hovered) hovered.style.outline = prevOutline;
    hovered = ev.target;
    prevOutline = hovered.style.outline;
    hovered.style.outline = '2px solid #ef4444';
  };
  const onKey = (ev) => {
    if (ev.key === 'Escape') {
      cleanup();
      updateWatchStatusText();
    }
  };
  const onClick = (ev) => {
    if (!isXyMode && ev.target === webview) return;
    ev.preventDefault();
    ev.stopPropagation();
    const x = Math.round(ev.clientX);
    const y = Math.round(ev.clientY);
    const sel = isXyMode ? '' : buildAppSelector(ev.target);
    cleanup();
    if (isXyMode) {
      watchTargetX.value = x;
      watchTargetY.value = y;
      showAppClickRing(x, y);
      statusText.textContent = `已获取全窗口坐标：X=${x}, Y=${y}`;
    } else {
      watchTargetInput.value = sel;
      statusText.textContent = `已记录选择器：${sel}`;
    }
    saveCurrentHostWatchRule();
    restartBackgroundWatch();
  };

  setTimeout(() => {
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseover', onOver, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
}

webview.addEventListener('console-message', (e) => {
  const msg = e.message || '';
  if (msg.startsWith('__IP_PICKED__:')) {
    try {
      const data = JSON.parse(msg.slice('__IP_PICKED__:'.length));
      if (!data) return;
      if (data.mode === 'watch' && data.selector) {
        watchSelectorInput.value = data.selector;
        statusText.textContent = `已记录监测选择器：${data.selector}`;
      } else if (data.mode === 'target' && data.selector) {
        watchTargetInput.value = data.selector;
        statusText.textContent = `已记录目标选择器：${data.selector}`;
      } else if (data.mode === 'page_xy') {
        watchTargetX.value = data.x;
        watchTargetY.value = data.y;
        statusText.textContent = `已获取网页坐标：X=${data.x}, Y=${data.y}`;
      }
      saveCurrentHostWatchRule();
      restartBackgroundWatch();
    } catch {}
  } else if (msg === '__IP_PICK_CANCEL__') {
    updateWatchStatusText();
  }
});

btnPickWatch.addEventListener('click', () => injectWebviewPicker('watch'));
btnClearWatch.addEventListener('click', () => {
  watchSelectorInput.value = '';
  watchTargetInput.value = '';
  watchTargetX.value = '';
  watchTargetY.value = '';
  watchDelayMs.value = 0;
  watchClickCount.value = 1;
  watchClickGapMs.value = 250;
  chkWatchEnable.checked = false;
  const host = getCurrentHost();
  if (host && watchRules[host]) {
    delete watchRules[host];
    saveWatchRules();
  }
  restartBackgroundWatch();
  updateWatchStatusText();
});
btnPickTarget.addEventListener('click', () => {
  const val = watchTargetType.value;
  if (val === 'app:custom') {
    startAppPicker(false);
  } else if (val === 'app:xy' || val === 'app:native_xy' || val === 'app:os_xy') {
    startAppPicker(true);
  } else if (val === 'page:custom') {
    injectWebviewPicker('target');
  } else if (val === 'page:xy' || val === 'page:native_xy' || val === 'page:os_xy') {
    injectWebviewPicker('page_xy');
  }
});

chkWatchEnable.addEventListener('change', () => {
  saveCurrentHostWatchRule();
  restartBackgroundWatch();
});
watchSelectorInput.addEventListener('input', () => {
  saveCurrentHostWatchRule();
  watchWasVisible = false;
  restartBackgroundWatch();
});
watchTimingMode.addEventListener('change', saveCurrentHostWatchRule);
watchDelayMs.addEventListener('input', saveCurrentHostWatchRule);
watchClickCount.addEventListener('input', saveCurrentHostWatchRule);
watchClickGapMs.addEventListener('input', saveCurrentHostWatchRule);
watchTargetType.addEventListener('change', () => {
  syncWatchTargetUi();
  saveCurrentHostWatchRule();
});
watchTargetInput.addEventListener('input', saveCurrentHostWatchRule);
watchTargetX.addEventListener('input', saveCurrentHostWatchRule);
watchTargetY.addEventListener('input', saveCurrentHostWatchRule);

async function clickInWebviewAt(wx, wy) {
  try {
    return await webview.executeJavaScript(`
      (() => {
        try {
          const showRing = (rx, ry) => {
            const wrap = document.createElement('div');
            wrap.style.cssText = 'position:fixed;left:' + rx + 'px;top:' + ry + 'px;width:36px;height:36px;border:3px solid #ef4444;border-radius:50%;background:rgba(239,68,68,.22);transform:translate(-50%,-50%);pointer-events:none;z-index:2147483647;box-shadow:0 0 10px rgba(239,68,68,.8);';
            const dot = document.createElement('div');
            dot.style.cssText = 'position:absolute;left:50%;top:50%;width:7px;height:7px;background:#ef4444;border-radius:50%;transform:translate(-50%,-50%);';
            wrap.appendChild(dot);
            document.body.appendChild(wrap);
            wrap.animate([
              { transform: 'translate(-50%,-50%) scale(0.7)', opacity: 1 },
              { transform: 'translate(-50%,-50%) scale(1.6)', opacity: 0 }
            ], { duration: 1400, easing: 'ease-out', fill: 'forwards' });
            setTimeout(() => wrap.remove(), 1450);
          };
          showRing(${wx}, ${wy});

          let el = document.elementFromPoint(${wx}, ${wy});
          while (el && el.shadowRoot) {
            const inner = el.shadowRoot.elementFromPoint(${wx}, ${wy});
            if (!inner || inner === el) break;
            el = inner;
          }
          if (!el || el.disabled) return 'none';
          const target = el.closest('a, button, input, textarea, select, label, [role="button"]') || el;
          const opts = { bubbles: true, cancelable: true, view: window, clientX: ${wx}, clientY: ${wy} };
          try { target.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch {}
          try { target.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
          try { if (typeof target.focus === 'function') target.focus(); } catch {}
          try { target.dispatchEvent(new FocusEvent('focus', { bubbles: false })); } catch {}
          try { target.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); } catch {}
          try { target.dispatchEvent(new PointerEvent('pointerup', opts)); } catch {}
          try { target.dispatchEvent(new MouseEvent('mouseup', opts)); } catch {}
          try { target.dispatchEvent(new MouseEvent('click', opts)); } catch {}
          try { target.click(); } catch {}
          return target.tagName ? target.tagName.toLowerCase() : 'el';
        } catch { return false; }
      })();
    `);
  } catch {
    return false;
  }
}

async function triggerWatchAction(stepIndex = 1, totalSteps = 1) {
  const modeVal = watchTargetType.value;
  const stepTag = totalSteps > 1 ? ` [${stepIndex}/${totalSteps}]` : '';
  const getWebviewIdSafe = () => { try { return webview.getWebContentsId(); } catch { return null; } };
  const checkXyInput = () => {
    if (watchTargetX.value.trim() === '' || watchTargetY.value.trim() === '') {
      watchStatusEl.textContent = '请先获取或填写 X / Y 坐标';
      watchStatusEl.style.color = '#dc2626';
      return false;
    }
    return true;
  };

  if (modeVal === 'app:os_xy' || modeVal === 'page:os_xy') {
    if (!checkXyInput()) return;
    const rawX = Number(watchTargetX.value), rawY = Number(watchTargetY.value);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return;
    const wvRect = webview.getBoundingClientRect();
    const appX = modeVal === 'page:os_xy' ? Math.round(wvRect.left + rawX) : Math.round(rawX);
    const appY = modeVal === 'page:os_xy' ? Math.round(wvRect.top + rawY) : Math.round(rawY);
    showAppClickRing(appX, appY);
    const res = await window.api.nativeClick({ mode: 'os', appX, appY });
    watchStatusEl.textContent = res && res.ok ? `${res.mode}(${res.x},${res.y})${stepTag} (${new Date().toLocaleTimeString()})` : `系统点击失败: ${res && res.error}`;
    watchStatusEl.style.color = res && res.ok ? '#059669' : '#dc2626';
    return;
  }

  if (modeVal === 'app:native_xy') {
    if (!checkXyInput()) return;
    const x = Number(watchTargetX.value), y = Number(watchTargetY.value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    showAppClickRing(x, y);
    const wvRect = webview.getBoundingClientRect();
    const inWv = x >= wvRect.left && x <= wvRect.right && y >= wvRect.top && y <= wvRect.bottom;
    const res = inWv
      ? await window.api.nativeClick({ mode: 'cdp', target: 'webview', webContentsId: getWebviewIdSafe(), x: Math.round(x - wvRect.left), y: Math.round(y - wvRect.top) })
      : await window.api.nativeClick({ mode: 'cdp', target: 'main', x: Math.round(x), y: Math.round(y) });
    watchStatusEl.textContent = res && res.ok ? `${res.mode || 'CDP'}注入(${x},${y})${stepTag} (${new Date().toLocaleTimeString()})` : `注入失败: ${res && res.error}`;
    watchStatusEl.style.color = res && res.ok ? '#059669' : '#dc2626';
    return;
  }

  if (modeVal === 'page:native_xy') {
    if (!checkXyInput()) return;
    const x = Number(watchTargetX.value), y = Number(watchTargetY.value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const wvRect = webview.getBoundingClientRect();
    showAppClickRing(Math.round(wvRect.left + x), Math.round(wvRect.top + y));
    const res = await window.api.nativeClick({ mode: 'cdp', target: 'webview', webContentsId: getWebviewIdSafe(), x: Math.round(x), y: Math.round(y) });
    watchStatusEl.textContent = res && res.ok ? `${res.mode || 'CDP'}网页(${x},${y})${stepTag} (${new Date().toLocaleTimeString()})` : `注入失败: ${res && res.error}`;
    watchStatusEl.style.color = res && res.ok ? '#059669' : '#dc2626';
    return;
  }

  if (modeVal === 'app:xy') {
    const x = Number(watchTargetX.value);
    const y = Number(watchTargetY.value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    showAppClickRing(x, y);

    const wvRect = webview.getBoundingClientRect();
    const insideWebview = x >= wvRect.left && x <= wvRect.right && y >= wvRect.top && y <= wvRect.bottom;

    if (insideWebview) {
      const wx = Math.round(x - wvRect.left);
      const wy = Math.round(y - wvRect.top);
      try { webview.focus(); } catch {}
      const tag = await clickInWebviewAt(wx, wy);
      watchStatusEl.textContent = `已点击窗口(${x},${y})→网页<${tag || 'el'}>${stepTag} (${new Date().toLocaleTimeString()})`;
      watchStatusEl.style.color = '#059669';
      return;
    }

    let el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (el && el !== webview) {
      const clickable = el.closest('button, a, input, textarea, select, label, [role="button"]') || el;
      if (!clickable.disabled) {
        const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y };
        try { clickable.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch {}
        try { clickable.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
        try { if (typeof clickable.focus === 'function') clickable.focus(); } catch {}
        try { clickable.dispatchEvent(new FocusEvent('focus', { bubbles: false })); } catch {}
        try { clickable.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); } catch {}
        try { clickable.dispatchEvent(new PointerEvent('pointerup', opts)); } catch {}
        try { clickable.dispatchEvent(new MouseEvent('mouseup', opts)); } catch {}
        try { clickable.dispatchEvent(new MouseEvent('click', opts)); } catch {}
        try { clickable.click(); } catch {}
      }
    }
    watchStatusEl.textContent = `已点击窗口(${x},${y})最顶层${stepTag} (${new Date().toLocaleTimeString()})`;
    watchStatusEl.style.color = '#059669';
    return;
  }

  if (modeVal === 'page:xy') {
    const x = Number(watchTargetX.value);
    const y = Number(watchTargetY.value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    try { webview.focus(); } catch {}
    const clickedTag = await clickInWebviewAt(x, y);
    if (clickedTag) {
      watchStatusEl.textContent = `已点击网页(${x},${y})最顶层 <${clickedTag}>${stepTag} (${new Date().toLocaleTimeString()})`;
      watchStatusEl.style.color = '#059669';
    }
    return;
  }

  if (modeVal.startsWith('app:')) {
    const appSel = modeVal === 'app:custom'
      ? watchTargetInput.value.trim()
      : modeVal.slice(4);
    if (!appSel) return;
    try {
      const btn = document.querySelector(appSel);
      if (btn && !btn.disabled) {
        const r = btn.getBoundingClientRect();
        showAppClickRing(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
        try { if (typeof btn.focus === 'function') btn.focus(); } catch {}
        btn.click();
        watchStatusEl.textContent = `已触发软件点击${stepTag} (${new Date().toLocaleTimeString()})`;
        watchStatusEl.style.color = '#059669';
      }
    } catch {}
    return;
  }

  if (modeVal === 'page:custom') {
    const pageSel = watchTargetInput.value.trim();
    const watchSel = watchSelectorInput.value.trim();
    if (!pageSel || pageSel === watchSel) return;
    try {
      try { webview.focus(); } catch {}
      const ok = await webview.executeJavaScript(`
        (() => {
          try {
            const el = document.querySelector(${JSON.stringify(pageSel)});
            if (!el || el.disabled) return false;
            const r = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            if (r.width < 4 || r.height < 4 || st.display === 'none' || st.visibility === 'hidden') return false;
            const rx = Math.round(r.left + r.width / 2);
            const ry = Math.round(r.top + r.height / 2);
            const wrap = document.createElement('div');
            wrap.style.cssText = 'position:fixed;left:' + rx + 'px;top:' + ry + 'px;width:36px;height:36px;border:3px solid #ef4444;border-radius:50%;background:rgba(239,68,68,.22);transform:translate(-50%,-50%);pointer-events:none;z-index:2147483647;box-shadow:0 0 10px rgba(239,68,68,.8);';
            const dot = document.createElement('div');
            dot.style.cssText = 'position:absolute;left:50%;top:50%;width:7px;height:7px;background:#ef4444;border-radius:50%;transform:translate(-50%,-50%);';
            wrap.appendChild(dot);
            document.body.appendChild(wrap);
            wrap.animate([
              { transform: 'translate(-50%,-50%) scale(0.7)', opacity: 1 },
              { transform: 'translate(-50%,-50%) scale(1.6)', opacity: 0 }
            ], { duration: 1400, easing: 'ease-out', fill: 'forwards' });
            setTimeout(() => wrap.remove(), 1450);
            try { if (typeof el.focus === 'function') el.focus(); } catch {}
            el.click();
            return true;
          } catch { return false; }
        })();
      `);
      if (ok) {
        watchStatusEl.textContent = `已触发页面点击${stepTag} (${new Date().toLocaleTimeString()})`;
        watchStatusEl.style.color = '#059669';
      }
    } catch {}
  }
}

async function waitForWatchedElementLoaded(sel, cycleId) {
  const startAt = Date.now();
  let lastSizeKey = '';
  let stableCount = 0;

  while (Date.now() - startAt < 15000) {
    if (!chkWatchEnable.checked || cycleId !== watchCycleId) return false;
    try {
      const state = await webview.executeJavaScript(`
        (() => {
          try {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return { visible: false };
            const r = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            if (r.width < 4 || r.height < 4 || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) {
              return { visible: false };
            }
            const imgs = el.tagName === 'IMG' ? [el] : Array.from(el.querySelectorAll('img'));
            const imgsReady = imgs.every(img => img.complete);
            const docReady = document.readyState === 'complete';
            const sizeKey = Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.width) + ',' + Math.round(r.height) + ',' + el.childElementCount;
            return { visible: true, ready: docReady && imgsReady, sizeKey };
          } catch {
            return { visible: false };
          }
        })();
      `);
      if (!state || !state.visible) return false;
      if (state.ready && state.sizeKey === lastSizeKey) {
        stableCount++;
        if (stableCount >= 2) return true;
      } else {
        stableCount = 0;
        lastSizeKey = state.sizeKey || '';
      }
    } catch {
      return false;
    }
    await wait(250);
  }
  return true;
}

async function runWatchTriggerSequence(sel, cycleId) {
  const mode = watchTimingMode.value;
  const delay = Math.max(0, Math.min(60000, Number(watchDelayMs.value) || 0));
  const count = Math.max(1, Math.min(20, Math.round(Number(watchClickCount.value) || 1)));
  const gap = Math.max(50, Math.min(10000, Number(watchClickGapMs.value) || 250));

  try {
    if (mode === 'loaded') {
      watchStatusEl.textContent = '已发现元素，等待加载完全...';
      watchStatusEl.style.color = '#d97706';
      const ok = await waitForWatchedElementLoaded(sel, cycleId);
      if (!ok || !chkWatchEnable.checked || cycleId !== watchCycleId) return;
    }

    if (delay > 0) {
      const endTime = Date.now() + delay;
      while (Date.now() < endTime) {
        if (!chkWatchEnable.checked || cycleId !== watchCycleId) return;
        const leftSec = Math.max(0, (endTime - Date.now()) / 1000).toFixed(1);
        watchStatusEl.textContent = `已发现元素，倒计时 ${leftSec}s 后点击...`;
        watchStatusEl.style.color = '#d97706';
        await wait(Math.min(200, Math.max(20, endTime - Date.now())));
      }
    }

    watchWasVisible = true;
    lastWatchTriggerTime = Date.now();

    for (let i = 0; i < count; i++) {
      if (!chkWatchEnable.checked || cycleId !== watchCycleId) break;
      await triggerWatchAction(i + 1, count);
      if (i < count - 1) await wait(gap);
    }
  } finally {
    watchPending = false;
  }
}

async function pollWatchElement() {
  if (!chkWatchEnable.checked || watchPending) return;
  const sel = watchSelectorInput.value.trim();
  if (!sel) return;

  try {
    const isVisibleNow = await webview.executeJavaScript(`
      (() => {
        try {
          const el = document.querySelector(${JSON.stringify(sel)});
          if (!el) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) return false;
          const st = getComputedStyle(el);
          return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
        } catch {
          return false;
        }
      })();
    `);

    if (isVisibleNow && !watchWasVisible) {
      if (Date.now() - lastWatchTriggerTime >= 2500) {
        watchPending = true;
        const cycleId = ++watchCycleId;
        await runWatchTriggerSequence(sel, cycleId);
      }
    } else if (!isVisibleNow) {
      if (watchWasVisible) {
        watchWasVisible = false;
        updateWatchStatusText();
      }
    }
  } catch {}
}

function restartBackgroundWatch() {
  if (watchTimer) {
    clearInterval(watchTimer);
    watchTimer = null;
  }
  watchCycleId++;
  watchPending = false;
  watchWasVisible = false;
  if (chkWatchEnable.checked && watchSelectorInput.value.trim()) {
    watchTimer = setInterval(pollWatchElement, 800);
    pollWatchElement();
  }
  updateWatchStatusText();
}

async function tryClickLoadMore() {
  if (!document.getElementById('chkLoadMore').checked) return false;
  if (Date.now() - lastPageClickTime < 3200) return false;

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

async function downloadBatch(items) {
  if (!items.length || dlRunning) return;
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
      try {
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
          if (targetFmt !== 'orig' && targetFmt !== fetched.ext && fetched.ext !== 'gif') {
            try {
              outBuf = await convertViaCanvas(fetched.buffer, fetched.mime, targetFmt, quality);
              outExt = targetFmt;
            } catch {}
          }
          const subfolder = useSubfolder ? makeFolderLabel(item) : '';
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
  statusText.textContent = `${tag}！成功 ${done} 张，去重跳过 ${dup} 张，失败 ${fail} 张${errTip}`;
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

function loadUrlAndWait(url, timeoutMs = 18000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; webview.removeEventListener('did-finish-load', finish); resolve(); } };
    webview.addEventListener('did-finish-load', finish);
    setTimeout(finish, timeoutMs);
    webview.loadURL(url);
  });
}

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
  statusText.textContent = `已从真 Chrome 导入 ${list.length} 张图片（已自动切到该页面分组）`;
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
document.getElementById('btnReload').addEventListener('click', () => {
  watchWasVisible = false;
  webview.reload();
});
document.getElementById('btnClear').addEventListener('click', () => {
  imagesMap.clear();
  renderedKeys.clear();
  selectedSource = 'all';
  currentPage = 1;
  renderCurrentPage();
});
document.getElementById('btnScanNow').addEventListener('click', () => scanDomImages(true));

webview.addEventListener('did-navigate', (e) => {
  urlInput.value = e.url;
  watchWasVisible = false;
  loadCurrentHostWatchRule(e.url, false);
});
webview.addEventListener('did-finish-load', () => {
  const curUrl = cleanPageUrl(webview.getURL());
  const curTitle = safePageTitle();
  if (curUrl && curTitle) urlTitleCache.set(curUrl, curTitle);
  loadCurrentHostWatchRule(curUrl, false);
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

async function executeConfiguredClickSequence() {
  const count = Math.max(1, Math.min(20, Math.round(Number(watchClickCount.value) || 1)));
  const gap = Math.max(50, Math.min(10000, Number(watchClickGapMs.value) || 250));
  for (let i = 0; i < count; i++) {
    await triggerWatchAction(i + 1, count);
    if (i < count - 1) await wait(gap);
  }
}

btnTestWatchClick.addEventListener('click', () => executeConfiguredClickSequence());

function restartNativeLoop() {
  if (nativeLoopTimer) { clearInterval(nativeLoopTimer); nativeLoopTimer = null; }
  if (!chkNativeLoop.checked) { updateWatchStatusText(); return; }
  const interval = Math.max(150, Math.min(60000, Number(nativeLoopMs.value) || 2000));
  const tick = async () => {
    if (!chkNativeLoop.checked || nativeLoopBusy) return;
    nativeLoopBusy = true;
    try { await executeConfiguredClickSequence(); } finally { nativeLoopBusy = false; }
  };
  tick();
  nativeLoopTimer = setInterval(tick, interval);
}

chkNativeLoop.addEventListener('change', restartNativeLoop);
nativeLoopMs.addEventListener('change', () => { if (chkNativeLoop.checked) restartNativeLoop(); });

document.getElementById('lightbox').addEventListener('click', () => {
  document.getElementById('lightbox').classList.remove('open');
});
