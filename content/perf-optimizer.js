(() => {
  if (window.__SB_PERF_OPTIMIZER_INSTALLED__) return;
  window.__SB_PERF_OPTIMIZER_INSTALLED__ = true;

  const STYLE_ID = 'sb-perf-style';
  const HOSTNAME = location.hostname.toLowerCase().replace(/^www\./, '');
  const MAX_DETACHED_BLOCKS = 150;
  const BLOCK_SELECTOR = 'article, section, footer, [role="article"], main > div';
  const supportsNativeLazyMedia =
    typeof HTMLMediaElement !== 'undefined' && Object.hasOwn(HTMLMediaElement.prototype, 'loading');

  const perfStats = {
    lazyMediaCount: 0,
    deferredBlocksCount: 0
  };

  let settings = {
    enabled: true,
    allowlistedDomains: [],
    lazyLoadMedia: true,
    viewportRenderMode: 'css', // 'off' | 'css' | 'dom'
    autoLearnTrackers: true,
    autoRejectCookies: true
  };
  let reportedTrackers = false;
  let cookieBannerHandled = false;

  const CMP_REJECT_SELECTORS = [
    '#onetrust-reject-all-handler',
    '#CybotCookiebotDialogBodyButtonDecline',
    '#didomi-notice-disagree-button',
    '.qc-cmp2-summary-buttons button[mode="secondary"]',
    '.cky-btn-reject',
    '.cmplz-deny',
    '.fc-cta-do-not-consent',
    '.rejectAll',
    '.cm-btn-decline',
    '._brlbs-refuse-btn',
    'button[data-testid="uc-deny-all-button"]'
  ].join(',');

  const REJECT_TEXT_RE = /^(reject all|decline all|deny all|refuse all|only necessary|necessary only|essential only|only essential|reject non-essential)$/i;
  const COOKIE_CTX_RE = /(cookie|consent|gdpr|privacy|cmp)/i;

  function unlockBodyScrollIfFrozen() {
    for (const el of [document.documentElement, document.body]) {
      if (!el) continue;
      if (el.style.overflow === 'hidden' || el.style.overflowY === 'hidden') {
        el.style.removeProperty('overflow');
        el.style.removeProperty('overflow-y');
      }
    }
  }

  function tryRejectCookieBanner() {
    if (cookieBannerHandled || !settings.autoRejectCookies || !isActive()) return true;

    // 1. Exact known CMP reject buttons
    const knownBtn = document.querySelector(CMP_REJECT_SELECTORS);
    if (knownBtn && knownBtn.offsetParent !== null) {
      knownBtn.click();
      cookieBannerHandled = true;
      setTimeout(unlockBodyScrollIfFrozen, 250);
      return true;
    }

    // 2. Safe scoped fallback: exact reject-label button inside a cookie/consent dialog
    const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i]');
    for (const dlg of dialogs) {
      if (dlg.offsetParent === null) continue;
      const ctx = `${dlg.id || ''} ${typeof dlg.className === 'string' ? dlg.className : ''} ${dlg.getAttribute('aria-label') || ''}`;
      if (!COOKIE_CTX_RE.test(ctx)) continue;
      for (const btn of dlg.querySelectorAll('button, [role="button"]')) {
        if (btn.offsetParent === null) continue;
        const txt = (btn.textContent || '').trim().replace(/\s+/g, ' ');
        if (REJECT_TEXT_RE.test(txt)) {
          btn.click();
          cookieBannerHandled = true;
          setTimeout(unlockBodyScrollIfFrozen, 250);
          return true;
        }
      }
    }
    return false;
  }

  function runCookieRejectorBriefly() {
    if (cookieBannerHandled || !settings.autoRejectCookies || !isActive()) return;
    if (tryRejectCookieBanner()) return;
    // Brief bounded check (at 600ms, 1800ms, 4000ms) for late-loading banners, then stops completely
    for (const delay of [600, 1800, 4000]) {
      setTimeout(() => {
        if (!cookieBannerHandled) tryRejectCookieBanner();
      }, delay);
    }
  }

  const processedMedia = new WeakSet();
  const processedBlocks = new WeakSet();
  const cssDeferredBlocks = new Set();
  const detachedMap = new Map(); // placeholder -> originalNode

  let mediaObserver = null;
  let domObserver = null;
  let mutObserver = null;
  let pendingRoots = new Set();
  let flushScheduled = false;

  function isDomainMatch(host, domain) {
    if (!host || !domain) return false;
    const h = host.toLowerCase();
    const d = domain.toLowerCase();
    return h === d || h.endsWith('.' + d);
  }

  function isActive() {
    if (!settings.enabled) return false;
    const list = settings.allowlistedDomains || [];
    return !list.some((d) => isDomainMatch(HOSTNAME, d));
  }

  function isHttpUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return url.startsWith('http://') || url.startsWith('https://') || url.startsWith('/') || url.startsWith('./') || url.startsWith('../');
  }

  function hasFrameworkMarkers(el) {
    for (const key of Object.keys(el)) {
      if (key.startsWith('__reactFiber') || key.startsWith('__reactProps') || key.startsWith('__vue')) {
        return true;
      }
    }
    return false;
  }

  function ensurePerfStyle(enable) {
    let styleEl = document.getElementById(STYLE_ID);
    if (!enable) {
      if (styleEl) styleEl.remove();
      return;
    }
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      styleEl.textContent = '.sb-cv-auto{content-visibility:auto!important;}';
      (document.head || document.documentElement).appendChild(styleEl);
    }
  }

  function getMediaObserver() {
    if (mediaObserver) return mediaObserver;
    mediaObserver = new IntersectionObserver(
      (entries, obs) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const video = entry.target;
          let changed = false;

          if (video.dataset.sbPoster) {
            video.poster = video.dataset.sbPoster;
            delete video.dataset.sbPoster;
          }
          if (video.dataset.sbPreload) {
            video.preload = video.dataset.sbPreload;
            delete video.dataset.sbPreload;
          }
          if (video.dataset.sbSrc) {
            video.src = video.dataset.sbSrc;
            delete video.dataset.sbSrc;
            changed = true;
          }
          for (const source of video.querySelectorAll('source[data-sb-src]')) {
            source.src = source.dataset.sbSrc;
            delete source.dataset.sbSrc;
            changed = true;
          }
          if (changed) {
            try { video.load(); } catch {}
          }
          obs.unobserve(video);
        }
      },
      { rootMargin: '250px 0px' }
    );
    return mediaObserver;
  }

  function getDomObserver() {
    if (domObserver) return domObserver;
    domObserver = new IntersectionObserver(
      (entries, obs) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const placeholder = entry.target;
          const original = detachedMap.get(placeholder);
          if (original && placeholder.isConnected) {
            placeholder.replaceWith(original);
            detachedMap.delete(placeholder);
          }
          obs.unobserve(placeholder);
        }
      },
      { rootMargin: '350px 0px' }
    );
    return domObserver;
  }

  function restoreAllDeferredBlocks() {
    // Restore Strict DOM placeholders
    for (const [placeholder, original] of detachedMap.entries()) {
      if (placeholder.isConnected) {
        placeholder.replaceWith(original);
      }
      if (domObserver) domObserver.unobserve(placeholder);
    }
    detachedMap.clear();

    // Restore Smart CSS blocks
    for (const el of cssDeferredBlocks) {
      if (el.isConnected) {
        el.classList.remove('sb-cv-auto');
        el.style.removeProperty('contain-intrinsic-size');
      }
    }
    cssDeferredBlocks.clear();
    ensurePerfStyle(false);
  }

  function optimizeMediaInRoots(roots) {
    if (!settings.lazyLoadMedia || !isActive()) return;

    const foldLimit = window.innerHeight * 1.15;
    const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const imgsToLazy = [];
    const videosToLazy = [];

    // Phase 1: Read-only measurement (zero DOM writes -> zero layout thrashing)
    for (const root of roots) {
      if (!root || root.nodeType !== 1) continue;

      const imgs = root.tagName === 'IMG' ? [root] : root.querySelectorAll('img');
      for (const img of imgs) {
        if (processedMedia.has(img)) continue;
        processedMedia.add(img);
        if (img.complete || img.getAttribute('loading') === 'lazy') continue;
        const rect = img.getBoundingClientRect();
        if (rect.top > foldLimit) {
          imgsToLazy.push(img);
        }
      }

      const videos = root.tagName === 'VIDEO' ? [root] : root.querySelectorAll('video');
      for (const video of videos) {
        if (processedMedia.has(video)) continue;
        processedMedia.add(video);

        // Safeguard: never interfere with blob:/MediaSource or actively playing videos
        const curSrc = video.currentSrc || video.getAttribute('src') || '';
        if (curSrc.startsWith('blob:') || curSrc.startsWith('mediastream:')) continue;
        if (!video.paused || video.readyState >= 2) continue;

        const rect = video.getBoundingClientRect();
        if (rect.top > foldLimit) {
          videosToLazy.push({ video, width: Math.round(rect.width), height: Math.round(rect.height) });
        }
      }
    }

    if (!imgsToLazy.length && !videosToLazy.length) return;

    // Phase 2: Batched write-only pass inside rAF
    requestAnimationFrame(() => {
      for (const img of imgsToLazy) {
        if (!img.isConnected) continue;
        img.loading = 'lazy';
        if (!img.decoding) img.decoding = 'async';
        perfStats.lazyMediaCount++;
      }

      for (const { video, width, height } of videosToLazy) {
        if (!video.isConnected) continue;

        // Ensure explicit non-zero box dimensions so lazy video can intersect viewport
        if (!video.hasAttribute('width') && width > 0) video.setAttribute('width', String(width));
        if (!video.hasAttribute('height') && height > 0) video.setAttribute('height', String(height));

        if (prefersReducedMotion && video.hasAttribute('autoplay')) {
          video.removeAttribute('autoplay');
          video.pause();
        }

        video.setAttribute('loading', 'lazy');
        const prevPreload = video.getAttribute('preload');
        video.preload = 'none';

        if (!supportsNativeLazyMedia) {
          let deferred = false;
          if (video.hasAttribute('poster') && isHttpUrl(video.getAttribute('poster'))) {
            video.dataset.sbPoster = video.getAttribute('poster');
            video.removeAttribute('poster');
            deferred = true;
          }
          if (prevPreload && prevPreload !== 'none') {
            video.dataset.sbPreload = prevPreload;
          }
          const rawSrc = video.getAttribute('src');
          if (rawSrc && isHttpUrl(rawSrc)) {
            video.dataset.sbSrc = rawSrc;
            video.removeAttribute('src');
            deferred = true;
          }
          for (const source of video.querySelectorAll('source[src]')) {
            const sUrl = source.getAttribute('src');
            if (sUrl && isHttpUrl(sUrl)) {
              source.dataset.sbSrc = sUrl;
              source.removeAttribute('src');
              deferred = true;
            }
          }
          if (deferred) {
            getMediaObserver().observe(video);
          }
        }

        perfStats.lazyMediaCount++;
      }
    });
  }

  function optimizeViewportInRoots(roots) {
    const mode = settings.viewportRenderMode;
    if (mode === 'off' || !isActive()) return;

    const foldLimit = window.innerHeight * 1.15;
    const maxBlockHeight = Math.min(2500, Math.max(1200, window.innerHeight * 3));
    const activeHashId = location.hash ? location.hash.slice(1) : '';
    const candidates = [];

    // Phase 1: Read-only measurement
    for (const root of roots) {
      if (!root || root.nodeType !== 1) continue;
      const list = root.matches && root.matches(BLOCK_SELECTOR)
        ? [root, ...root.querySelectorAll(BLOCK_SELECTOR)]
        : root.querySelectorAll(BLOCK_SELECTOR);

      for (const el of list) {
        if (processedBlocks.has(el)) continue;
        if (el === document.body || el === document.documentElement) continue;
        const tag = el.tagName;
        if (tag === 'HEADER' || tag === 'NAV' || tag === 'DIALOG' || tag === 'MAIN') continue;
        if (el.id === 'app' || el.id === 'root' || el.id === '__next') continue;
        if (activeHashId && (el.id === activeHashId || el.querySelector(`#${CSS.escape(activeHashId)}`))) continue;
        if (el.dataset.sbPlaceholder) continue;
        if (el.querySelector('dialog, [role="dialog"]')) continue;

        const rect = el.getBoundingClientRect();
        if (rect.top <= foldLimit) continue;
        if (rect.height < 120 || rect.height > maxBlockHeight) continue;

        const pos = getComputedStyle(el).position;
        if (pos === 'fixed' || pos === 'sticky') continue;

        if (mode === 'dom') {
          if (detachedMap.size + candidates.length >= MAX_DETACHED_BLOCKS) break;
          // Skip risky subtrees (iframes reload on re-insert; forms/videos/SPAs keep state)
          if (el.querySelector('iframe, canvas, form, input, textarea, select, video')) continue;
          if (hasFrameworkMarkers(el)) continue;
        }

        processedBlocks.add(el);
        candidates.push({ el, height: Math.round(rect.height) });
      }
    }

    if (!candidates.length) return;

    // Phase 2: Batched write-only pass inside rAF
    requestAnimationFrame(() => {
      if (mode === 'css') {
        ensurePerfStyle(true);
        for (const { el, height } of candidates) {
          if (!el.isConnected) continue;
          el.classList.add('sb-cv-auto');
          el.style.containIntrinsicSize = `auto none auto ${height}px`;
          cssDeferredBlocks.add(el);
          perfStats.deferredBlocksCount++;
        }
      } else if (mode === 'dom') {
        const obs = getDomObserver();
        for (const { el, height } of candidates) {
          if (!el.isConnected || !el.parentElement) continue;
          const placeholder = document.createElement('div');
          placeholder.className = 'sb-dom-placeholder';
          placeholder.dataset.sbPlaceholder = '1';
          placeholder.style.cssText = `min-height:${height}px;contain:strict;`;
          detachedMap.set(placeholder, el);
          el.replaceWith(placeholder);
          obs.observe(placeholder);
          perfStats.deferredBlocksCount++;
        }
      }
    });
  }

  function scheduleFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    const run = () => {
      flushScheduled = false;
      const roots = [...pendingRoots];
      pendingRoots.clear();
      if (!roots.length || !isActive()) return;
      optimizeMediaInRoots(roots);
      optimizeViewportInRoots(roots);
    };
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(run, { timeout: 250 });
    } else {
      setTimeout(run, 150);
    }
  }

  function startObserver() {
    if (mutObserver) mutObserver.disconnect();
    if (!isActive() || (!settings.lazyLoadMedia && settings.viewportRenderMode === 'off')) return;

    mutObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType === 1 && !node.dataset?.sbPlaceholder) {
            pendingRoots.add(node);
          }
        }
      }
      if (pendingRoots.size) scheduleFlush();
    });
    mutObserver.observe(document.body || document.documentElement, { childList: true, subtree: true });
  }

  function reportThirdPartyTrackersOnce() {
    if (reportedTrackers || !settings.autoLearnTrackers || !isActive() || !HOSTNAME) return;
    reportedTrackers = true;

    const collect = () => {
      try {
        const entries = performance.getEntriesByType('resource') || [];
        const thirdPartyHosts = new Set();
        for (const entry of entries) {
          const type = entry.initiatorType || '';
          if (type !== 'script' && type !== 'beacon' && type !== 'xmlhttprequest' && type !== 'fetch') continue;
          let host = '';
          try {
            host = new URL(entry.name).hostname.toLowerCase().replace(/^www\./, '');
          } catch {
            continue;
          }
          if (!host || isDomainMatch(host, HOSTNAME) || isDomainMatch(HOSTNAME, host)) continue;
          thirdPartyHosts.add(host);
          if (thirdPartyHosts.size >= 30) break;
        }
        if (thirdPartyHosts.size > 0) {
          chrome.runtime.sendMessage({
            type: 'REPORT_THIRD_PARTY_DOMAINS',
            firstPartyHost: HOSTNAME,
            domains: [...thirdPartyHosts]
          }).catch(() => {});
        }
      } catch {}
    };

    setTimeout(() => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(collect, { timeout: 2000 });
      else collect();
    }, 3000);
  }

  function runOptimization() {
    if (!isActive()) {
      restoreAllDeferredBlocks();
      if (mutObserver) mutObserver.disconnect();
      return;
    }
    if (settings.viewportRenderMode === 'off') {
      restoreAllDeferredBlocks();
    }
    if (document.body) {
      optimizeMediaInRoots([document.body]);
      optimizeViewportInRoots([document.body]);
    }
    startObserver();
    reportThirdPartyTrackersOnce();
    runCookieRejectorBriefly();
  }

  // Restore all detached DOM blocks before printing or #anchor navigation
  window.addEventListener('beforeprint', restoreAllDeferredBlocks);
  window.addEventListener('hashchange', restoreAllDeferredBlocks);

  // Respond to popup stats queries (zero background SW wakeups)
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === 'GET_PERF_STATS') {
      sendResponse({ ...perfStats, currentlyDetached: detachedMap.size });
      return false;
    }
    return false;
  });

  // React live to settings changes
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let changed = false;
    let modeChanged = false;
    for (const key of ['enabled', 'allowlistedDomains', 'lazyLoadMedia', 'viewportRenderMode', 'autoLearnTrackers', 'autoRejectCookies']) {
      if (changes[key]) {
        settings[key] = changes[key].newValue;
        changed = true;
        if (key === 'viewportRenderMode' || key === 'enabled' || key === 'allowlistedDomains') {
          modeChanged = true;
        }
      }
    }
    if (modeChanged) restoreAllDeferredBlocks();
    if (changed) runOptimization();
  });

  // Init
  (async () => {
    try {
      const stored = await chrome.storage.local.get(settings);
      settings = { ...settings, ...stored };
      runOptimization();
    } catch {
      // Ignore invalidated context
    }
  })();
})();
