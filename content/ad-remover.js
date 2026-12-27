(() => {
  if (window.__SB_AD_REMOVER_INSTALLED__) return;
  window.__SB_AD_REMOVER_INSTALLED__ = true;

  const SB = (globalThis.__SB__ = globalThis.__SB__ || {});
  const STYLE_ID = SB.STYLE_ID || 'sb-cosmetic-style';
  const TOAST_HOST_ID = SB.TOAST_HOST_ID || 'sb-toast-host';
  const HOSTNAME = SB.HOSTNAME || location.hostname.toLowerCase().replace(/^www\./, '');

  const pageStats = {
    popupsBlocked: 0,
    elementsRemoved: 0,
    videoAdsCleaned: 0
  };

  let currentSettings = {
    enabled: true,
    enableCosmeticFilters: true,
    ignoreGenericCosmetic: false,
    popupBlockMode: 'balanced',
    videoClickGuard: true,
    forceVideoControls: true,
    defaultMuteVideo: true,
    showVideoTools: true,
    videoEnhanceMode: 'off',
    autoCleanEmbeds: false,
    preferredHlsQuality: 'best',
    hlsStartTime: '',
    hlsEndTime: '',
    selectorRemoveMode: 'remove',
    showPopupToast: true,
    allowlistedDomains: [],
    compiledCustomCosmetic: {
      generic: [],
      genericRemove: [],
      specific: {},
      specificRemove: {},
      exceptions: {}
    },
    compiledCustomPopups: []
  };

  const REAPPLY_KEYS = new Set([
    'enabled',
    'enableCosmeticFilters',
    'ignoreGenericCosmetic',
    'popupBlockMode',
    'videoClickGuard',
    'forceVideoControls',
    'defaultMuteVideo',
    'showVideoTools',
    'videoEnhanceMode',
    'autoCleanEmbeds',
    'selectorRemoveMode',
    'showPopupToast',
    'allowlistedDomains',
    'compiledCustomCosmetic',
    'compiledCustomPopups'
  ]);

  let activeHideSelectors = [];
  let activeRemoveSelectors = [];
  let observer = null;
  let pendingNodes = new Set();
  let flushScheduled = false;
  let videoScanScheduled = false;

  const isDomainMatch = SB.isDomainMatch || ((h, d) => {
    if (!h || !d) return false;
    const a = h.toLowerCase();
    const b = d.toLowerCase();
    return a === b || a.endsWith('.' + b);
  });

  function isSiteAllowlisted(settings) {
    const list = settings.allowlistedDomains || [];
    if (list.some((d) => isDomainMatch(HOSTNAME, d))) return true;
    if (window !== window.top && document.referrer) {
      try {
        const refHost = new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, '');
        if (list.some((d) => isDomainMatch(refHost, d))) return true;
      } catch {}
    }
    return false;
  }

  function isActive() {
    return Boolean(currentSettings.enabled) && !isSiteAllowlisted(currentSettings);
  }

  // Expose live shared context to hls-downloader.js and video-enhancer.js
  SB.settings = currentSettings;
  SB.isActive = isActive;
  SB.incVideoAds = (n = 1) => { pageStats.videoAdsCleaned += n; };

  function getHostVariants(host) {
    if (!host) return [];
    const parts = host.split('.');
    const out = [];
    for (let i = 0; i <= parts.length - 2; i++) out.push(parts.slice(i).join('.'));
    if (parts.length === 1) out.push(host);
    return out;
  }

  function isValidSelector(sel) {
    if (!sel || typeof sel !== 'string') return false;
    try {
      if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
        return CSS.supports(`selector(${sel})`);
      }
      document.createDocumentFragment().querySelector(sel);
      return true;
    } catch {
      return false;
    }
  }

  function collectDomainSelectors(map, hostVariants) {
    const out = [];
    if (!map || typeof map !== 'object') return out;
    for (const h of hostVariants) {
      if (Array.isArray(map[h])) out.push(...map[h]);
    }
    return out;
  }

  function buildActiveSelectors() {
    if (currentSettings.enableCosmeticFilters === false) {
      activeHideSelectors = [];
      activeRemoveSelectors = [];
      return;
    }

    const ubo = globalThis.__SB_UBO_COSMETIC__ || {
      generic: [], genericRemove: [], specific: {}, specificRemove: {}, exceptions: {}, popupDomains: []
    };
    const custom = currentSettings.compiledCustomCosmetic || {
      generic: [], genericRemove: [], specific: {}, specificRemove: {}, exceptions: {}
    };

    const hostVariants = getHostVariants(HOSTNAME);
    const exceptions = new Set([
      ...collectDomainSelectors(ubo.exceptions, hostVariants),
      ...collectDomainSelectors(custom.exceptions, hostVariants)
    ]);

    const hideSet = new Set();
    const removeSet = new Set();
    const skipGeneric = Boolean(currentSettings.ignoreGenericCosmetic);

    const addIfValid = (list, targetSet) => {
      if (!Array.isArray(list)) return;
      for (const s of list) {
        if (!exceptions.has(s) && isValidSelector(s)) targetSet.add(s);
      }
    };

    if (!skipGeneric) addIfValid(ubo.generic, hideSet);
    addIfValid(collectDomainSelectors(ubo.specific, hostVariants), hideSet);
    if (!skipGeneric) addIfValid(custom.generic, hideSet);
    addIfValid(collectDomainSelectors(custom.specific, hostVariants), hideSet);

    if (!skipGeneric) addIfValid(ubo.genericRemove, removeSet);
    addIfValid(collectDomainSelectors(ubo.specificRemove, hostVariants), removeSet);
    if (!skipGeneric) addIfValid(custom.genericRemove, removeSet);
    addIfValid(collectDomainSelectors(custom.specificRemove, hostVariants), removeSet);

    for (const s of removeSet) hideSet.add(s);

    activeHideSelectors = [...hideSet];
    activeRemoveSelectors = currentSettings.selectorRemoveMode === 'remove'
      ? [...hideSet]
      : [...removeSet];
  }

  function pushMainWorldConfig(active) {
    const uboPopups = (globalThis.__SB_UBO_COSMETIC__ && globalThis.__SB_UBO_COSMETIC__.popupDomains) || [];
    const customPopups = (currentSettings.compiledCustomPopups || [])
      .filter((r) => !r.initiatorDomains?.length || r.initiatorDomains.some((d) => isDomainMatch(HOSTNAME, d)))
      .map((r) => r.domain);

    window.dispatchEvent(new CustomEvent('shieldblock:config', {
      detail: {
        enabled: active,
        mode: active ? currentSettings.popupBlockMode : 'off',
        videoClickGuard: active && currentSettings.videoClickGuard !== false,
        popupDomains: [...new Set([...uboPopups, ...customPopups])]
      }
    }));
  }

  function applyCosmeticStyle(active) {
    let styleEl = document.getElementById(STYLE_ID);
    if (!active || activeHideSelectors.length === 0) {
      if (styleEl) styleEl.remove();
      return;
    }

    const chunks = [];
    for (let i = 0; i < activeHideSelectors.length; i += 64) {
      chunks.push(`${activeHideSelectors.slice(i, i + 64).join(',')}{display:none!important;visibility:hidden!important;}`);
    }
    const cssText = chunks.join('\n');

    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(styleEl);
    }
    if (styleEl.textContent !== cssText) styleEl.textContent = cssText;
  }

  async function removeElementsBatched(elements) {
    if (!elements.length) return;
    const BATCH = 20;
    for (let i = 0; i < elements.length; i += BATCH) {
      const slice = elements.slice(i, i + BATCH);
      await new Promise((resolve) => requestAnimationFrame(() => {
        for (const el of slice) {
          if (el && el.isConnected && el.id !== STYLE_ID && el.id !== TOAST_HOST_ID) {
            el.remove();
            pageStats.elementsRemoved++;
          }
        }
        resolve();
      }));
      if (globalThis.scheduler && typeof globalThis.scheduler.yield === 'function') {
        await globalThis.scheduler.yield();
      }
    }
  }

  function collectMatchesInRoots(roots) {
    if (!activeRemoveSelectors.length) return [];
    const matched = new Set();
    const combined = activeRemoveSelectors.join(',');

    for (const root of roots) {
      if (!root || root.nodeType !== 1 || root.id === STYLE_ID || root.id === TOAST_HOST_ID) continue;
      try {
        if (root.matches && root.matches(combined)) matched.add(root);
        for (const el of root.querySelectorAll(combined)) matched.add(el);
      } catch {
        for (const sel of activeRemoveSelectors) {
          try {
            if (root.matches && root.matches(sel)) matched.add(root);
            for (const el of root.querySelectorAll(sel)) matched.add(el);
          } catch {}
        }
      }
    }
    return [...matched];
  }

  function scheduleFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    const run = () => {
      flushScheduled = false;
      const nodes = [...pendingNodes];
      pendingNodes.clear();
      if (nodes.length) {
        const matches = collectMatchesInRoots(nodes);
        if (matches.length) removeElementsBatched(matches);
      }
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 200 });
    else setTimeout(run, 120);
  }

  function removeInvisibleClickShields() {
    if (!document.body) return 0;
    const vpArea = (window.innerWidth || 1) * (window.innerHeight || 1);
    const iframes = [...document.querySelectorAll('iframe')].filter((f) => {
      const r = f.getBoundingClientRect();
      return r.width >= 250 && r.height >= 150;
    });

    let removed = 0;
    for (const el of document.body.querySelectorAll('div, a, span')) {
      if (el.id === TOAST_HOST_ID || el.dataset?.sbVideoTools || el.dataset?.sbPlaceholder) continue;
      if (el.children.length > 0 || (el.textContent || '').trim().length > 0) continue;

      const st = getComputedStyle(el);
      if (st.display === 'none' || st.pointerEvents === 'none') continue;
      if (st.position !== 'fixed' && st.position !== 'absolute') continue;

      const opacity = parseFloat(st.opacity);
      const zIndex = parseInt(st.zIndex, 10) || 0;
      const isGhostOpacity = opacity > 0 && opacity <= 0.05;
      const isTransparentPointer =
        (opacity === 0 || st.backgroundColor === 'rgba(0, 0, 0, 0)' || st.backgroundColor === 'transparent') &&
        st.cursor === 'pointer' && zIndex >= 9999;

      if (!isGhostOpacity && !isTransparentPointer) continue;

      const er = el.getBoundingClientRect();
      if (er.width < 150 || er.height < 100) continue;

      const coversViewport = (er.width * er.height) / vpArea >= 0.45;
      let coversIframe = false;
      if (!coversViewport && iframes.length) {
        for (const frame of iframes) {
          const fr = frame.getBoundingClientRect();
          const ow = Math.max(0, Math.min(er.right, fr.right) - Math.max(er.left, fr.left));
          const oh = Math.max(0, Math.min(er.bottom, fr.bottom) - Math.max(er.top, fr.top));
          if ((ow * oh) / Math.max(1, fr.width * fr.height) >= 0.45) {
            coversIframe = true;
            break;
          }
        }
      }

      if (coversViewport || coversIframe) {
        el.remove();
        removed++;
        pageStats.videoAdsCleaned++;
      }
    }
    return removed;
  }

  function scanVideoAdOverlays(aggressive = false) {
    let removedOverlays = removeInvisibleClickShields();
    const videos = document.querySelectorAll('video');
    if (!videos.length) return { fixedVideos: 0, removedOverlays };

    for (const video of videos) {
      const vr = video.getBoundingClientRect();
      if (vr.width < 120 || vr.height < 80) continue;
      if (aggressive) {
        video.style.setProperty('pointer-events', 'auto', 'important');
        video.controls = true;
      }

      const container = video.parentElement;
      if (!container) continue;
      for (const el of container.querySelectorAll('a, div, iframe, span')) {
        if (el === video || el.contains(video) || el.id === TOAST_HOST_ID || el.dataset?.sbVideoTools) continue;
        if (el.querySelector('button, input, [role="button"], [role="slider"]')) continue;
        const cls = typeof el.className === 'string' ? el.className : '';
        if (SB.LEGIT_PLAYER_CLASS_RE?.test(cls)) continue;

        const er = el.getBoundingClientRect();
        if (er.width < 60 || er.height < 40) continue;
        const ow = Math.max(0, Math.min(er.right, vr.right) - Math.max(er.left, vr.left));
        const oh = Math.max(0, Math.min(er.bottom, vr.bottom) - Math.max(er.top, vr.top));
        const overlapRatio = (ow * oh) / Math.max(1, vr.width * vr.height);
        if (overlapRatio < 0.45) continue;

        const st = getComputedStyle(el);
        if (st.position !== 'absolute' && st.position !== 'fixed') continue;

        const zIndex = parseInt(st.zIndex, 10) || 0;
        const opacity = parseFloat(st.opacity);
        const bg = st.backgroundColor || '';
        const isTransparent = opacity < 0.08 || ((bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') && (st.backgroundImage || 'none') === 'none');
        const textLen = (el.textContent || '').trim().length;

        let shouldRemove = false;
        if (el.tagName === 'A') {
          const target = (el.getAttribute('target') || '').toLowerCase();
          let linkHost = '';
          try { linkHost = new URL(el.href, location.href).hostname.toLowerCase().replace(/^www\./, ''); } catch {}
          if (target === '_blank' || !el.getAttribute('href') || el.getAttribute('href') === '#' || (linkHost && !isDomainMatch(linkHost, HOSTNAME))) {
            shouldRemove = true;
          }
        } else if (aggressive && isTransparent && textLen === 0) {
          shouldRemove = true;
        } else if (!aggressive && isTransparent && textLen === 0 && (zIndex >= 2 || overlapRatio > 0.7)) {
          shouldRemove = true;
        }

        if (shouldRemove) {
          el.style.setProperty('display', 'none', 'important');
          el.style.setProperty('pointer-events', 'none', 'important');
          removedOverlays++;
          pageStats.videoAdsCleaned++;
        }
      }
    }

    return { fixedVideos: videos.length, removedOverlays };
  }

  SB.scanVideoAdOverlays = scanVideoAdOverlays;

  function scheduleVideoScan() {
    if (videoScanScheduled) return;
    videoScanScheduled = true;
    setTimeout(() => {
      videoScanScheduled = false;
      if (isActive()) {
        if (currentSettings.videoClickGuard) scanVideoAdOverlays(false);
        SB.video?.enhanceAllVideos();
      }
    }, 250);
  }

  function startObserver() {
    if (observer) observer.disconnect();
    observer = new MutationObserver((mutations) => {
      let sawVideoOrShield = false;
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType === 1) {
            if (activeRemoveSelectors.length) pendingNodes.add(node);
            if (
              node.tagName === 'VIDEO' ||
              node.tagName === 'IFRAME' ||
              (node.tagName === 'DIV' && node.children.length === 0 && node.style && (node.style.position === 'fixed' || node.style.position === 'absolute')) ||
              (node.querySelector && node.querySelector('video'))
            ) {
              sawVideoOrShield = true;
            }
          }
        }
      }
      if (pendingNodes.size) scheduleFlush();
      if (sawVideoOrShield) scheduleVideoScan();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function showBlockedToast(url, fromVideo) {
    if (!currentSettings.showPopupToast || window !== window.top) return;
    let host = document.getElementById(TOAST_HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = TOAST_HOST_ID;
      host.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:2147483647;pointer-events:auto;';
      document.documentElement.appendChild(host);
    }
    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    let shortHost = 'popup';
    try { shortHost = new URL(url, location.href).hostname || 'popup'; } catch {}

    shadow.innerHTML = `
      <style>
        .toast {
          font: 12px/1.4 system-ui, -apple-system, sans-serif;
          background: #111827; color: #f9fafb; border: 1px solid #374151;
          border-radius: 8px; padding: 8px 12px; box-shadow: 0 8px 24px rgba(0,0,0,0.35);
          display: flex; align-items: center; gap: 10px; max-width: 320px;
        }
        .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        button {
          background: #2563eb; color: #fff; border: none; border-radius: 5px;
          padding: 4px 8px; font-size: 11px; cursor: pointer; flex-shrink: 0;
        }
        button:hover { background: #1d4ed8; }
      </style>
      <div class="toast">
        <span class="label">${fromVideo ? 'Video ad blocked' : 'Popup blocked'}: ${shortHost.replace(/[<>&"]/g, '')}</span>
        ${url && url !== 'about:blank' ? '<button id="allow-btn" type="button">Allow once</button>' : ''}
      </div>
    `;

    const allowBtn = shadow.getElementById('allow-btn');
    if (allowBtn) {
      allowBtn.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('shieldblock:allow-popup', { detail: { url } }));
        host.remove();
      });
    }

    clearTimeout(host.__sbTimer);
    host.__sbTimer = setTimeout(() => host.remove(), 4000);
  }

  function applyAll() {
    SB.settings = currentSettings;
    const active = isActive();
    pushMainWorldConfig(active);
    if (!active) {
      applyCosmeticStyle(false);
      SB.video?.removeAllVideoToolBars();
      if (observer) observer.disconnect();
      return;
    }

    buildActiveSelectors();
    applyCosmeticStyle(true);
    startObserver();

    const initialSweep = () => {
      if (activeRemoveSelectors.length && document.body) {
        const matches = collectMatchesInRoots([document.body]);
        if (matches.length) removeElementsBatched(matches);
      }
      if (currentSettings.videoClickGuard) scanVideoAdOverlays(false);
      SB.video?.enhanceAllVideos();
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initialSweep, { once: true });
    } else {
      initialSweep();
    }
  }

  function onLateVideoEvent(e) {
    if (!e || !e.target || e.target.tagName !== 'VIDEO' || !isActive()) return;
    scheduleVideoScan();
  }
  document.addEventListener('loadedmetadata', onLateVideoEvent, true);
  document.addEventListener('canplay', onLateVideoEvent, true);
  document.addEventListener('play', onLateVideoEvent, true);

  window.addEventListener('shieldblock:popup-blocked', (e) => {
    pageStats.popupsBlocked++;
    const detail = e.detail || {};
    showBlockedToast(detail.url, Boolean(detail.fromVideo));
  });

  window.addEventListener('shieldblock:video-ad-cleaned', (e) => {
    pageStats.videoAdsCleaned += (e.detail && e.detail.count) || 1;
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'VIDEO_KEY_CMD') {
      const video = SB.video?.findActiveVideoInFrame();
      if (video) SB.video.runVideoKeyAction(video, message.key, message.code, Boolean(message.shiftKey));
      sendResponse({ ok: Boolean(video) });
      return false;
    }
    if (message.type === 'GET_PAGE_STATS') {
      sendResponse({ ...pageStats, hasVideo: document.querySelectorAll('video').length > 0 });
      return false;
    }
    if (message.type === 'RESTORE_VIDEO') {
      const scanRes = scanVideoAdOverlays(true);
      const cleanRes = SB.video ? SB.video.cleanAllVideosInFrame() : { fixedVideos: 0, removedOverlays: 0 };
      SB.video?.enhanceAllVideos();
      sendResponse({
        fixedVideos: Math.max(scanRes.fixedVideos, cleanRes.fixedVideos),
        removedOverlays: scanRes.removedOverlays + cleanRes.removedOverlays
      });
      return false;
    }
    if (message.type === 'HLS_CMD' && SB.hls) {
      (async () => {
        sendResponse(await SB.hls.handleHlsCommand(message));
      })();
      return true;
    }
    if (message.type === 'TOGGLE_PIP' && SB.video) {
      (async () => {
        sendResponse(await SB.video.togglePipInFrame());
      })();
      return true;
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let needsReapply = false;
    for (const key of Object.keys(currentSettings)) {
      if (changes[key]) {
        currentSettings[key] = changes[key].newValue;
        if (REAPPLY_KEYS.has(key)) needsReapply = true;
      }
    }
    SB.settings = currentSettings;
    if (needsReapply) applyAll();
  });

  // Instant outbound bounce-redirect unwrapper + <a ping> sanitizer (zero idle CPU: runs only on click)
  const REDIRECT_UNWRAPPERS = [
    { hostRe: /^(?:www\.)?google\.[a-z.]+$/i, path: '/url', params: ['q', 'url'] },
    { hostRe: /^(?:www\.|m\.)?youtube\.com$/i, path: '/redirect', params: ['q'] },
    { hostRe: /^lm?\.facebook\.com$/i, path: '/l.php', params: ['u'] },
    { hostRe: /^l\.instagram\.com$/i, path: '/', params: ['u'] },
    { hostRe: /^out\.reddit\.com$/i, path: '/', params: ['url'] },
    { hostRe: /^steamcommunity\.com$/i, path: '/linkfilter/', params: ['u', 'url'] },
    { hostRe: /^t\.umblr\.com$/i, path: '/redirect', params: ['z'] },
    { hostRe: /^(?:www\.|m\.)?vk\.com$/i, path: '/away.php', params: ['to'] }
  ];

  function unwrapRedirectUrl(rawHref) {
    if (!rawHref || typeof rawHref !== 'string') return '';
    let parsed;
    try {
      parsed = new URL(rawHref, location.href);
    } catch {
      return '';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    for (const rule of REDIRECT_UNWRAPPERS) {
      if (!rule.hostRe.test(parsed.hostname)) continue;
      if (rule.path !== '/' && !parsed.pathname.startsWith(rule.path)) continue;
      for (const p of rule.params) {
        const candidate = parsed.searchParams.get(p);
        if (!candidate) continue;
        try {
          const target = new URL(candidate);
          if (target.protocol === 'http:' || target.protocol === 'https:') {
            return target.href;
          }
        } catch {}
      }
    }
    return '';
  }

  function cleanClickedLink(e) {
    if (!isActive()) return;
    const target = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!target) return;
    if (target.hasAttribute('ping')) target.removeAttribute('ping');
    const unwrapped = unwrapRedirectUrl(target.href);
    if (unwrapped && unwrapped !== target.href) {
      target.href = unwrapped;
    }
  }

  document.addEventListener('mousedown', cleanClickedLink, true);
  document.addEventListener('click', cleanClickedLink, true);
  document.addEventListener('auxclick', cleanClickedLink, true);
  SB.unwrapRedirectUrl = unwrapRedirectUrl;

  buildActiveSelectors();
  applyCosmeticStyle(true);

  (async () => {
    try {
      const stored = await chrome.storage.local.get(currentSettings);
      currentSettings = { ...currentSettings, ...stored };
      SB.settings = currentSettings;
      applyAll();
    } catch {}
  })();
})();
