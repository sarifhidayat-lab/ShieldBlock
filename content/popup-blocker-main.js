(() => {
  if (window.__SB_POPUP_MAIN_INSTALLED__) return;
  window.__SB_POPUP_MAIN_INSTALLED__ = true;

  const origOpen = window.open.bind(window);
  const origAnchorClick = HTMLAnchorElement.prototype.click;
  const origFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origCreateObjectURL = URL.createObjectURL.bind(URL);

  const HLS_URL_RE = /(?:\.m3u8(?:[/?#&]|$)|[?&](?:format|type)=m3u8)/i;
  const DASH_URL_RE = /\.mpd(?:[/?#&]|$)/i;
  const DIRECT_PATH_RE = /\.(mp4|webm|m4v)$/i;
  const AUDIO_M4A_PATH_RE = /\.(m4a|aac)(?:[?#]|$)/i;
  const AUDIO_WEBM_PATH_RE = /\.(weba|opus)(?:[?#]|$)/i;
  const SEGMENT_PATH_RE = /(?:\.(ts|m4s|vtt|key)$|\/seg[-_]?\d+)/i;
  const seenMediaUrls = new Map(); // url -> kind

  function normalizeAudioStreamUrl(parsedUrl) {
    const host = parsedUrl.hostname.toLowerCase();
    const path = parsedUrl.pathname || '';
    // YouTube / DASH videoplayback URLs include per-chunk &range=...; strip chunk params to get full stream URL
    if (host.includes('googlevideo.com') || path.includes('/videoplayback')) {
      const mime = (parsedUrl.searchParams.get('mime') || '').toLowerCase();
      if (!mime.startsWith('audio/')) return null;
      const clean = new URL(parsedUrl.href);
      for (const p of ['range', 'rn', 'rbuf', 'ump', 'srfvp']) clean.searchParams.delete(p);
      const kind = mime.includes('mp4') || mime.includes('aac') ? 'audio-m4a' : 'audio-webm';
      return { url: clean.href, kind };
    }
    return null;
  }

  function dispatchDetectedMedia(url, kind) {
    try {
      window.dispatchEvent(new CustomEvent('shieldblock:media-detected', {
        detail: { url, kind }
      }));
    } catch {}
  }

  function reportDetectedMedia(rawUrl, kindOverride = '') {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl, location.href);
    } catch {
      return;
    }
    let resolved = parsedUrl.href;
    if (!resolved.startsWith('http://') && !resolved.startsWith('https://') && !resolved.startsWith('blob:')) return;

    const ytAudio = normalizeAudioStreamUrl(parsedUrl);
    if (ytAudio) {
      resolved = ytAudio.url;
      kindOverride = ytAudio.kind;
    }

    const pathname = parsedUrl.pathname || '';
    // Never classify individual HLS/DASH segments (e.g. /video.mp4/seg-17-v1-a1.ts) as direct video files!
    if (kindOverride !== 'hls' && kindOverride !== 'blob-file' && kindOverride !== 'audio-m4a' && kindOverride !== 'audio-webm' && SEGMENT_PATH_RE.test(pathname)) {
      return;
    }

    let kind = kindOverride;
    if (!kind) {
      if (HLS_URL_RE.test(resolved)) kind = 'hls';
      else if (DASH_URL_RE.test(resolved)) kind = 'dash';
      else if (AUDIO_M4A_PATH_RE.test(pathname)) kind = 'audio-m4a';
      else if (AUDIO_WEBM_PATH_RE.test(pathname)) kind = 'audio-webm';
      else if (DIRECT_PATH_RE.test(pathname)) kind = 'direct';
      else return;
    }

    if (seenMediaUrls.has(resolved)) return;
    if (seenMediaUrls.size > 40) seenMediaUrls.clear();
    seenMediaUrls.set(resolved, kind);
    dispatchDetectedMedia(resolved, kind);
  }

  // Lightweight media stream URL & HLS content sniffer (catches disguised URLs without .m3u8)
  if (origFetch) {
    window.fetch = function shieldBlockFetch(input, init) {
      let reqUrl = '';
      try {
        reqUrl = typeof input === 'string' ? input : (input && input.url) || '';
        if (reqUrl) reportDetectedMedia(reqUrl);
      } catch {}
      const promise = origFetch(input, init);
      (async () => {
        try {
          const res = await promise;
          const ct = (res && res.headers && res.headers.get('content-type')) || '';
          if (/mpegurl/i.test(ct)) {
            reportDetectedMedia(res.url || reqUrl, 'hls');
          } else if (/^audio\/(mp4|m4a|aac)/i.test(ct)) {
            reportDetectedMedia(res.url || reqUrl, 'audio-m4a');
          } else if (/^audio\/(webm|ogg)/i.test(ct)) {
            reportDetectedMedia(res.url || reqUrl, 'audio-webm');
          } else if (/^video\/(mp4|webm)/i.test(ct)) {
            reportDetectedMedia(res.url || reqUrl, 'direct');
          }
        } catch {}
      })();
      return promise;
    };
  }

  XMLHttpRequest.prototype.open = function shieldBlockXhrOpen(method, url) {
    try {
      if (typeof url === 'string') {
        reportDetectedMedia(url);
        this.__sbUrl = url;
      }
      if (!this.__sbSniffBound) {
        this.__sbSniffBound = true;
        this.addEventListener('load', function onSbXhrLoad() {
          try {
            if ((this.responseType === '' || this.responseType === 'text') && typeof this.responseText === 'string') {
              if (this.responseText.startsWith('#EXTM3U')) {
                reportDetectedMedia(this.responseURL || this.__sbUrl || '', 'hls');
              }
            }
          } catch {}
        });
      }
    } catch {}
    return origXhrOpen.apply(this, arguments);
  };

  URL.createObjectURL = function shieldBlockCreateObjectURL(obj) {
    const blobUrl = origCreateObjectURL(obj);
    try {
      if (obj instanceof Blob && (!obj.type || obj.type.startsWith('video/'))) {
        reportDetectedMedia(blobUrl, 'blob-file');
      }
    } catch {}
    return blobUrl;
  };

  const state = {
    enabled: true,
    mode: 'balanced', // 'off' | 'balanced' | 'strict'
    videoClickGuard: true,
    popupDomains: new Set([
      'popads.net', 'popcash.net', 'propellerads.com', 'exoclick.com',
      'adsterra.com', 'juicyads.com', 'clickadu.com', 'hilltopads.net',
      'adcash.com', 'onclkds.com', 'doubleclick.net', 'googlesyndication.com'
    ])
  };

  let lastRealAnchorClickAt = 0;
  let lastVideoGesture = null; // { time, video, target, wasPaused }

  function getHost(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      return new URL(url, location.href).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  function isSameSite(hostA, hostB) {
    if (!hostA || !hostB) return false;
    return hostA === hostB || hostA.endsWith('.' + hostB) || hostB.endsWith('.' + hostA);
  }

  function matchesPopupDomain(host) {
    if (!host) return false;
    for (const d of state.popupDomains) {
      if (host === d || host.endsWith('.' + d)) return true;
    }
    return false;
  }

  function createDummyWindow(url) {
    const loc = { href: url || 'about:blank', replace() {}, assign() {} };
    return {
      closed: false,
      close() { this.closed = true; },
      focus() {},
      blur() {},
      postMessage() {},
      location: loc,
      document: { write() {}, close() {}, open() {} }
    };
  }

  function notifyBlocked(url, reason, fromVideo = false) {
    try {
      window.dispatchEvent(new CustomEvent('shieldblock:popup-blocked', {
        detail: { url: String(url || ''), reason, fromVideo }
      }));
    } catch {
      // Ignore cross-realm dispatch issues
    }
  }

  function notifyVideoAdCleaned(count = 1) {
    try {
      window.dispatchEvent(new CustomEvent('shieldblock:video-ad-cleaned', {
        detail: { count }
      }));
    } catch {
      // Ignore
    }
  }

  function findVideoUnderPoint(x, y) {
    const videos = document.querySelectorAll('video');
    for (const v of videos) {
      const r = v.getBoundingClientRect();
      if (r.width >= 120 && r.height >= 80 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        return v;
      }
    }
    return null;
  }

  const LEGIT_PLAYER_CLASS_RE = /\b(ytp-|html5-video-player|vjs-|plyr|jw-|vp-|shaka-|art-|dplayer-|xgplayer|bilibili|bpx-player)/i;

  function isLegitPlayerElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const cls = typeof el.className === 'string' ? el.className : '';
    const id = el.id || '';
    if (LEGIT_PLAYER_CLASS_RE.test(cls) || LEGIT_PLAYER_CLASS_RE.test(id)) return true;
    return false;
  }

  function hasPlayerControls(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'VIDEO') return true;
    if (el.getAttribute('role') === 'button' || el.getAttribute('role') === 'slider') return true;
    if (el.dataset && el.dataset.sbVideoTools) return true;
    return Boolean(el.querySelector('button, input, [role="button"], [role="slider"]'));
  }

  function isOverlayAdOverVideo(el, video) {
    if (!el || !video || el === video || el.contains(video) || el === document.body || el === document.documentElement) {
      return false;
    }
    if (hasPlayerControls(el) || isLegitPlayerElement(el)) return false;

    const tag = el.tagName;
    // Any external/blank link covering a video is a classic click-hijack
    if (tag === 'A') {
      const href = el.getAttribute('href') || '';
      const target = (el.getAttribute('target') || '').toLowerCase();
      const host = getHost(href);
      const curHost = location.hostname.toLowerCase().replace(/^www\./, '');
      if (target === '_blank' || !href || href === '#' || href.startsWith('javascript:') || (host && !isSameSite(host, curHost)) || matchesPopupDomain(host)) {
        return true;
      }
    }

    const style = getComputedStyle(el);
    const opacity = parseFloat(style.opacity);
    const bg = style.backgroundColor || '';
    const bgImg = style.backgroundImage || 'none';
    const isTransparent = opacity < 0.08 || ((bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') && bgImg === 'none');
    const textLen = (el.textContent || '').trim().length;

    // Empty transparent fixed/absolute cover positioned over >60% of the video (any z-index)
    if ((style.position === 'fixed' || style.position === 'absolute') && isTransparent && textLen === 0) {
      const er = el.getBoundingClientRect();
      const vr = video.getBoundingClientRect();
      const overlapW = Math.max(0, Math.min(er.right, vr.right) - Math.max(er.left, vr.left));
      const overlapH = Math.max(0, Math.min(er.bottom, vr.bottom) - Math.max(er.top, vr.top));
      const videoArea = Math.max(1, vr.width * vr.height);
      if ((overlapW * overlapH) / videoArea > 0.6) {
        return true;
      }
    }
    return false;
  }

  // Peel ALL stacked ad overlays sitting visually above the video at (x, y) in a single click
  function peelVideoOverlaysAt(x, y, video) {
    let peeled = 0;
    try {
      const stack = document.elementsFromPoint(x, y);
      for (const el of stack) {
        if (el === video || el === document.body || el === document.documentElement) break;
        if (el.contains(video) || hasPlayerControls(el) || isLegitPlayerElement(el)) continue;
        if (isOverlayAdOverVideo(el, video)) {
          el.style.setProperty('display', 'none', 'important');
          el.style.setProperty('pointer-events', 'none', 'important');
          peeled++;
        }
      }
    } catch {}
    if (peeled > 0) notifyVideoAdCleaned(peeled);
    return peeled;
  }

  function restoreVideoAfterHijack(gesture) {
    if (!gesture || !gesture.video) return;
    const { video, target, wasPaused, x, y } = gesture;

    // Peel all stacked overlays at click point so user doesn't have to click 5-6 times
    let peeled = peelVideoOverlaysAt(x, y, video);
    if (peeled === 0 && target && target !== video && !target.contains(video) && !hasPlayerControls(target) && !isLegitPlayerElement(target)) {
      target.style.setProperty('display', 'none', 'important');
      target.style.setProperty('pointer-events', 'none', 'important');
      notifyVideoAdCleaned(1);
    }

    // Play/pause synchronously while the user gesture is still active!
    try {
      if (wasPaused && video.paused) {
        video.play().catch(() => {});
      } else if (!wasPaused && !video.paused) {
        video.pause();
      }
    } catch {}

    // Also guard against site listeners that pause/swallow right after our microtask
    setTimeout(() => {
      try {
        if (wasPaused && video.paused) {
          video.play().catch(() => {});
        }
      } catch {}
    }, 50);
  }

  function shouldBlockPopup(url, sourceType) {
    if (!state.enabled || state.mode === 'off') return { block: false };

    const curHost = location.hostname.toLowerCase().replace(/^www\./, '');
    const targetHost = getHost(url);
    const fromVideo = Boolean(state.videoClickGuard && lastVideoGesture && (Date.now() - lastVideoGesture.time) < 400);

    // Always block known uBO $popup domains (preserve fromVideo!)
    if (targetHost && matchesPopupDomain(targetHost)) {
      return { block: true, reason: 'ubo-popup-domain', fromVideo };
    }

    // Never block same-site popups in balanced mode (unless triggered by a video click hijack)
    if (state.mode === 'balanced' && targetHost && isSameSite(curHost, targetHost) && !fromVideo) {
      return { block: false };
    }

    if (state.mode === 'strict') {
      if (!targetHost || !isSameSite(curHost, targetHost)) {
        return { block: true, reason: 'strict-mode', fromVideo };
      }
      return { block: false };
    }

    // Balanced mode:
    // 1. Block popups triggered while clicking on/over a video
    if (fromVideo) {
      return { block: true, reason: 'video-click-hijack', fromVideo: true };
    }
    // 2. Block synthetic off-DOM anchor clicks
    if (sourceType === 'synthetic-anchor') {
      return { block: true, reason: 'synthetic-blank-click', fromVideo };
    }
    // 3. Block window.open to cross-origin or empty about:blank popunders
    const isEmptyPopunder = !url || url === 'about:blank' || url === '';
    const recentRealAnchor = (Date.now() - lastRealAnchorClickAt) < 120;
    if (isEmptyPopunder || (!recentRealAnchor && targetHost && !isSameSite(curHost, targetHost))) {
      return { block: true, reason: 'cross-origin-popup', fromVideo };
    }

    return { block: false };
  }

  // 1. Override window.open
  try {
    Object.defineProperty(window, 'open', {
      configurable: true,
      writable: true,
      value: function shieldBlockOpen(url, target, features) {
        const decision = shouldBlockPopup(url, 'window.open');
        if (decision.block) {
          notifyBlocked(url, decision.reason, Boolean(decision.fromVideo));
          if (decision.fromVideo && lastVideoGesture) {
            restoreVideoAfterHijack(lastVideoGesture);
            lastVideoGesture = null;
          }
          return createDummyWindow(url);
        }
        return origOpen(url, target, features);
      }
    });
  } catch {
    // Fallback assignment if defineProperty fails
    window.open = function shieldBlockOpen(url, target, features) {
      const decision = shouldBlockPopup(url, 'window.open');
      if (decision.block) {
        notifyBlocked(url, decision.reason, Boolean(decision.fromVideo));
        if (decision.fromVideo && lastVideoGesture) {
          restoreVideoAfterHijack(lastVideoGesture);
          lastVideoGesture = null;
        }
        return createDummyWindow(url);
      }
      return origOpen(url, target, features);
    };
  }

  // 2. Override HTMLAnchorElement.prototype.click to block synthetic _blank popups
  HTMLAnchorElement.prototype.click = function shieldBlockAnchorClick() {
    const targetAttr = (this.getAttribute('target') || '').toLowerCase();
    const href = this.href || this.getAttribute('href') || '';
    const isOffDomOrHidden = !this.isConnected || this.offsetWidth === 0 || this.offsetHeight === 0;

    if (targetAttr === '_blank' && (isOffDomOrHidden || matchesPopupDomain(getHost(href)))) {
      const decision = shouldBlockPopup(href, 'synthetic-anchor');
      if (decision.block) {
        notifyBlocked(href, decision.reason, Boolean(decision.fromVideo));
        if (decision.fromVideo && lastVideoGesture) {
          restoreVideoAfterHijack(lastVideoGesture);
          lastVideoGesture = null;
        }
        return;
      }
    }
    return origAnchorClick.apply(this, arguments);
  };

  // 3. Capturing-phase click & pointerdown guard for video click-hijacks and overlay links
  function handleCaptureGesture(e) {
    if (!state.enabled) return;

    const target = e.target && e.target.nodeType === 1 ? e.target : null;
    if (!target) return;

    // Instantly kill ghost click-hijack shields (opacity: 0.0001 / 0.01 fixed/absolute empty divs over page or iframe)
    if (target.children && target.children.length === 0 && (target.textContent || '').trim().length === 0 && !hasPlayerControls(target) && !isLegitPlayerElement(target)) {
      const st = getComputedStyle(target);
      const op = parseFloat(st.opacity);
      if ((st.position === 'fixed' || st.position === 'absolute') && op > 0 && op <= 0.05) {
        const er = target.getBoundingClientRect();
        if (er.width >= 150 && er.height >= 100) {
          e.preventDefault();
          e.stopImmediatePropagation();
          target.remove();
          notifyVideoAdCleaned(1);
          return;
        }
      }
    }

    // Track legitimate visible in-DOM anchor clicks
    const anchor = target.closest ? target.closest('a[href]') : null;
    if (anchor && anchor.offsetWidth > 0 && anchor.offsetHeight > 0 && !findVideoUnderPoint(e.clientX, e.clientY)) {
      lastRealAnchorClickAt = Date.now();
    }

    // Check if click happened on or directly over a <video>
    if (state.videoClickGuard) {
      const video = target.tagName === 'VIDEO' ? target : findVideoUnderPoint(e.clientX, e.clientY);
      if (video) {
        lastVideoGesture = {
          time: Date.now(),
          video,
          target,
          wasPaused: video.paused,
          x: e.clientX,
          y: e.clientY
        };

        const checkEl = anchor || target;
        const vr = video.getBoundingClientRect();
        const inBottomControlZone = e.clientY >= vr.bottom - 56;

        // If user clicked the bottom 56px native play/seek bar and an overlay intercepted it,
        // disable pointer-events on obstructing non-control layers so native controls are clickable!
        if (inBottomControlZone && target !== video && !target.contains(video) && !hasPlayerControls(target) && !isLegitPlayerElement(target)) {
          try {
            const stack = document.elementsFromPoint(e.clientX, e.clientY);
            for (const el of stack) {
              if (el === video || el === document.body || el === document.documentElement) break;
              if (el.contains(video) || hasPlayerControls(el) || isLegitPlayerElement(el)) continue;
              el.style.setProperty('pointer-events', 'none', 'important');
            }
          } catch {}
        }

        if (isOverlayAdOverVideo(checkEl, video)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          peelVideoOverlaysAt(e.clientX, e.clientY, video);
          checkEl.style.setProperty('display', 'none', 'important');
          checkEl.style.setProperty('pointer-events', 'none', 'important');
          if (anchor && anchor.href) {
            notifyBlocked(anchor.href, 'video-overlay-link', true);
          }
          // Turn the VERY FIRST click into normal video play/pause
          if (e.type === 'click') {
            if (video.paused) video.play().catch(() => {});
            else video.pause();
          }
          return;
        }
      }
    }

    // Block invisible full-viewport click-hijack <a target="_blank"> overlays anywhere on page
    if (state.mode !== 'off' && anchor && (anchor.getAttribute('target') || '').toLowerCase() === '_blank') {
      const href = anchor.href || '';
      const host = getHost(href);
      if (matchesPopupDomain(host)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        notifyBlocked(href, 'ubo-popup-link', false);
      }
    }
  }

  window.addEventListener('pointerdown', handleCaptureGesture, true);
  window.addEventListener('mousedown', handleCaptureGesture, true);
  window.addEventListener('click', handleCaptureGesture, true);

  // 4. Receive config updates & "Allow once" commands from ad-remover.js
  window.addEventListener('shieldblock:config', (e) => {
    const cfg = e.detail;
    if (!cfg || typeof cfg !== 'object') return;
    if (typeof cfg.enabled === 'boolean') state.enabled = cfg.enabled;
    if (typeof cfg.mode === 'string') state.mode = cfg.mode;
    if (typeof cfg.videoClickGuard === 'boolean') state.videoClickGuard = cfg.videoClickGuard;
    if (Array.isArray(cfg.popupDomains)) {
      state.popupDomains = new Set(cfg.popupDomains);
    }
    // Replay any early-detected media URLs so ad-remover never misses them
    for (const [url, kind] of seenMediaUrls.entries()) {
      dispatchDetectedMedia(url, kind);
    }
  });

  function scanCurrentPageMedia() {
    // 1. Replay already-sniffed URLs
    for (const [url, kind] of seenMediaUrls.entries()) {
      dispatchDetectedMedia(url, kind);
    }

    // 2. Scan PerformanceResourceTiming for any videoplayback / audio / m3u8 URLs
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const name = entries[i]?.name;
        if (name) reportDetectedMedia(name);
      }
    } catch {}

    // 3. Extract direct audio/video URLs from YouTube player response (when exposed without cipher)
    try {
      const mp = document.getElementById('movie_player');
      const resp = (mp && typeof mp.getPlayerResponse === 'function' && mp.getPlayerResponse()) ||
        window.ytInitialPlayerResponse;
      const formats = resp?.streamingData?.adaptiveFormats;
      if (Array.isArray(formats)) {
        const audioFormats = formats
          .filter((f) => f && typeof f.url === 'string' && typeof f.mimeType === 'string' && f.mimeType.startsWith('audio/'))
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
        // Prefer audio/mp4 (.m4a) highest bitrate first, then audio/webm
        const mp4Audio = audioFormats.find((f) => f.mimeType.includes('audio/mp4'));
        const webmAudio = audioFormats.find((f) => f.mimeType.includes('audio/webm'));
        if (webmAudio) dispatchDetectedMedia(webmAudio.url, 'audio-webm');
        if (mp4Audio) dispatchDetectedMedia(mp4Audio.url, 'audio-m4a');
      }
    } catch {}
  }

  window.addEventListener('shieldblock:scan-media', () => {
    scanCurrentPageMedia();
  });

  window.addEventListener('shieldblock:allow-popup', (e) => {
    const url = e.detail && e.detail.url;
    if (url) origOpen(url, '_blank', 'noopener');
  });
})();
