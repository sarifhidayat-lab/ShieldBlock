(() => {
  if (globalThis.__SB_VIDEO_ENHANCER_INSTALLED__) return;
  globalThis.__SB_VIDEO_ENHANCER_INSTALLED__ = true;

  const SB = globalThis.__SB__;
  if (!SB || !SB.hls) return;

  const VIDEO_CTRL_STYLE_ID = 'sb-video-controls-style';
  const VIDEO_ENHANCE_SVG_ID = 'sb-video-enhance-svg';
  const ENHANCE_ORDER = ['off', 'sharp', 'vivid', 'bright'];
  const ENHANCE_MODES = {
    off: { label: 'Enhance', hud: 'Enhance: Off', filter: '' },
    sharp: {
      label: 'Sharp ✓',
      hud: '✨ Enhance: Sharp',
      filter: 'url(#sb-enhance-sharp) contrast(1.06) saturate(1.05)'
    },
    vivid: {
      label: 'Vivid ✓',
      hud: '✨ Enhance: Vivid',
      filter: 'url(#sb-enhance-vivid) contrast(1.12) saturate(1.22) brightness(1.03)'
    },
    bright: {
      label: 'Bright ✓',
      hud: '✨ Enhance: Bright',
      filter: 'url(#sb-enhance-sharp) brightness(1.18) contrast(1.08) saturate(1.08)'
    }
  };

  function ensureEnhanceSvgFilters() {
    if (document.getElementById(VIDEO_ENHANCE_SVG_ID)) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = VIDEO_ENHANCE_SVG_ID;
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none;opacity:0;';
    svg.innerHTML = [
      '<defs>',
      '<filter id="sb-enhance-sharp" color-interpolation-filters="sRGB">',
      '<feConvolveMatrix order="3" kernelMatrix="0 -0.45 0 -0.45 2.8 -0.45 0 -0.45 0" preserveAlpha="true"/>',
      '</filter>',
      '<filter id="sb-enhance-vivid" color-interpolation-filters="sRGB">',
      '<feConvolveMatrix order="3" kernelMatrix="0 -0.6 0 -0.6 3.4 -0.6 0 -0.6 0" preserveAlpha="true"/>',
      '</filter>',
      '</defs>'
    ].join('');
    (document.body || document.documentElement).appendChild(svg);
  }

  function applyVideoEnhance(video, mode) {
    if (!video) return 'off';
    const safeMode = Object.prototype.hasOwnProperty.call(ENHANCE_MODES, mode) ? mode : 'off';
    const spec = ENHANCE_MODES[safeMode];
    if (safeMode === 'off') {
      video.style.removeProperty('filter');
      delete video.dataset.sbEnhance;
      return 'off';
    }
    ensureEnhanceSvgFilters();
    video.style.setProperty('filter', spec.filter, 'important');
    video.dataset.sbEnhance = safeMode;
    return safeMode;
  }
  const mutedOnce = new WeakSet();
  const controlsObserved = new WeakSet();
  const playObserved = new WeakSet();
  const seekPreviewAttached = new WeakSet();
  const cleanedVideos = new WeakSet();
  const videoToolHosts = new WeakMap();
  const activeCleanups = new Set(); // cleanup callbacks for SPA teardown
  let manualCleanActive = false;
  let keyboardSeekInstalled = false;

  const getSettings = () => SB.settings || {};
  const isActive = () => Boolean(SB.isActive && SB.isActive());

  function isThirdPartyEmbed() {
    if (window === window.top) return false;
    if (SB.SAFE_PLAYER_DOMAINS.some((d) => SB.isDomainMatch(SB.HOSTNAME, d))) return false;
    if (document.referrer) {
      try {
        const refHost = new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, '');
        if (refHost && SB.isDomainMatch(SB.HOSTNAME, refHost)) return false;
      } catch {}
    }
    return true;
  }

  function hideHostileSibling(el, video) {
    if (!el || el.nodeType !== 1 || el === video || el.contains(video)) return false;
    if (el.id === SB.STYLE_ID || el.id === SB.TOAST_HOST_ID || el.dataset?.sbVideoTools) return false;
    if (el.tagName === 'STYLE' || el.tagName === 'SCRIPT' || el.tagName === 'LINK') return false;
    el.style.setProperty('display', 'none', 'important');
    el.style.setProperty('pointer-events', 'none', 'important');
    return true;
  }

  function ensureVideoControlsStyle(enable) {
    let styleEl = document.getElementById(VIDEO_CTRL_STYLE_ID);
    if (!enable) {
      if (styleEl) styleEl.remove();
      return;
    }
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = VIDEO_CTRL_STYLE_ID;
      styleEl.textContent = [
        'video.sb-force-controls::-webkit-media-controls,',
        'video.sb-force-controls::-webkit-media-controls-enclosure {',
        '  display: flex !important;',
        '  visibility: visible !important;',
        '  opacity: 1 !important;',
        '}'
      ].join('\n');
      (document.head || document.documentElement).appendChild(styleEl);
    }
  }

  function activateCleanPlayer(video) {
    if (!video || !video.isConnected) return 0;
    let stripped = 0;

    ensureVideoControlsStyle(true);
    video.classList.add('sb-force-controls');
    video.controls = true;
    video.removeAttribute('controlslist');
    video.disablePictureInPicture = false;
    video.removeAttribute('disablepictureinpicture');
    video.style.setProperty('pointer-events', 'auto', 'important');
    if (getComputedStyle(video).position === 'static') {
      video.style.setProperty('position', 'relative', 'important');
    }
    video.style.setProperty('z-index', '2147483645', 'important');
    video.style.setProperty('visibility', 'visible', 'important');
    video.style.setProperty('opacity', '1', 'important');

    const container = video.parentElement;
    if (container) {
      for (const child of [...container.children]) {
        if (hideHostileSibling(child, video)) stripped++;
      }

      const wrapperParent = container.parentElement;
      if (wrapperParent && wrapperParent !== document.body && wrapperParent !== document.documentElement) {
        const vr = video.getBoundingClientRect();
        const wr = wrapperParent.getBoundingClientRect();
        if (wr.width <= vr.width * 1.25 && wr.height <= vr.height * 1.25) {
          for (const child of [...wrapperParent.children]) {
            if (child === container || child.contains(video)) continue;
            if (hideHostileSibling(child, video)) stripped++;
          }
        }
      }

      if (window !== window.top && document.body) {
        const vr = video.getBoundingClientRect();
        for (const el of document.body.querySelectorAll('a, div, iframe, span, media-video-layout, media-controls')) {
          if (el === video || el.contains(video) || el.dataset?.sbVideoTools || el.id === SB.TOAST_HOST_ID) continue;
          const st = getComputedStyle(el);
          if (el.tagName !== 'MEDIA-VIDEO-LAYOUT' && el.tagName !== 'MEDIA-CONTROLS' && st.position !== 'fixed' && st.position !== 'absolute') continue;
          const er = el.getBoundingClientRect();
          if (er.width >= vr.width * 0.4 && er.height >= vr.height * 0.4) {
            if (hideHostileSibling(el, video)) stripped++;
          }
        }
      }
    }

    if (!cleanedVideos.has(video)) {
      cleanedVideos.add(video);
      const shieldEvent = (e) => { e.stopPropagation(); };
      for (const ev of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart']) {
        video.addEventListener(ev, shieldEvent, false);
      }

      if (container) {
        const cleanObs = new MutationObserver((mutations) => {
          if (!video.isConnected) {
            cleanObs.disconnect();
            return;
          }
          for (const m of mutations) {
            for (const node of m.addedNodes) {
              if (hideHostileSibling(node, video)) SB.incVideoAds(1);
            }
          }
        });
        cleanObs.observe(container, { childList: true });
      }
    }

    if (stripped > 0) SB.incVideoAds(stripped);
    return stripped;
  }

  function cleanAllVideosInFrame() {
    manualCleanActive = true;
    const videos = [...document.querySelectorAll('video')].filter((v) => {
      const r = v.getBoundingClientRect();
      return r.width >= 120 && r.height >= 80;
    });
    let removedOverlays = 0;
    for (const v of videos) removedOverlays += activateCleanPlayer(v);
    return { fixedVideos: videos.length, removedOverlays };
  }

  function unblockVideoBottomControls(video) {
    if (!video || !video.isConnected || !getSettings().forceVideoControls) return;
    if (SB.SAFE_PLAYER_DOMAINS.some((d) => SB.isDomainMatch(SB.HOSTNAME, d))) return;
    const container = video.parentElement;
    if (!container) return;

    const vr = video.getBoundingClientRect();
    if (vr.width < 120 || vr.height < 80) return;
    const bottomZoneTop = vr.bottom - 56;

    for (const el of container.querySelectorAll('a, div, span, iframe')) {
      if (el === video || el.contains(video) || el.id === SB.TOAST_HOST_ID || el.dataset?.sbVideoTools) continue;
      if (el.querySelector('button, input, [role="button"], [role="slider"]')) continue;
      const cls = typeof el.className === 'string' ? el.className : '';
      if (SB.LEGIT_PLAYER_CLASS_RE.test(cls)) continue;

      const er = el.getBoundingClientRect();
      if (er.width < 40 || er.height < 20) continue;
      if (er.bottom < bottomZoneTop || er.top > vr.bottom || er.right < vr.left || er.left > vr.right) continue;

      const st = getComputedStyle(el);
      if (st.pointerEvents === 'none') continue;
      if (st.position === 'absolute' || st.position === 'fixed') {
        const textLen = (el.textContent || '').trim().length;
        if (textLen === 0 || el.tagName === 'A') {
          el.style.setProperty('pointer-events', 'none', 'important');
        } else if (er.height > vr.height * 0.6) {
          el.style.setProperty('bottom', '56px', 'important');
        }
      }
    }
  }

  function hasVisibleCustomControls(video) {
    let root = video.parentElement;
    for (let depth = 0; depth < 3 && root && root !== document.body && root !== document.documentElement; depth++) {
      const ctrlCandidates = root.querySelectorAll(
        'media-controls, media-video-layout, media-time-slider, .vds-controls, .vjs-control-bar, .jw-controls, .jw-controlbar, .plyr__controls, .ytp-chrome-bottom, .art-bottom, .dplayer-controller, .fp-controls, .fluid_controls_container, [class*="control-bar"], [class*="controlbar"], [class*="controls"], [role="slider"], input[type="range"]'
      );
      for (const el of ctrlCandidates) {
        if (el === video || el.contains(video) || el.dataset?.sbVideoTools) continue;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) < 0.05) continue;
        const r = el.getBoundingClientRect();
        if (r.width >= 40 && r.height >= 12) return true;
      }
      root = root.parentElement;
    }
    return false;
  }

  function enforceControlsOnVideo(video) {
    if (!video || !getSettings().forceVideoControls) return;
    if (!cleanedVideos.has(video) && hasVisibleCustomControls(video)) {
      video.classList.remove('sb-force-controls');
      if (video.controls) video.controls = false;
      return;
    }
    ensureVideoControlsStyle(true);
    video.classList.add('sb-force-controls');
    if (!video.controls) video.controls = true;
    if (video.hasAttribute('controlslist')) video.removeAttribute('controlslist');
    if (video.disablePictureInPicture) video.disablePictureInPicture = false;
    if (video.hasAttribute('disablepictureinpicture')) video.removeAttribute('disablepictureinpicture');
    video.style.setProperty('pointer-events', 'auto', 'important');
  }

  function attachSeekPreview(video) {
    if (seekPreviewAttached.has(video)) return;
    const vr = video.getBoundingClientRect();
    if (vr.width < 200 || vr.height < 120) return;
    seekPreviewAttached.add(video);

    const host = document.createElement('div');
    host.dataset.sbVideoTools = '1';
    host.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;display:none;';
    document.documentElement.appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        .preview {
          background: rgba(15, 23, 42, 0.94);
          border: 1px solid rgba(148, 163, 184, 0.5);
          border-radius: 7px;
          padding: 4px;
          box-shadow: 0 8px 20px rgba(0,0,0,0.55);
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 3px;
          transform: translate(-50%, -100%);
        }
        canvas {
          width: 160px;
          height: 90px;
          border-radius: 4px;
          background: #020617;
          display: none;
        }
        .time {
          font: 600 11px/1.2 ui-monospace, SFMono-Regular, monospace;
          color: #f8fafc;
          padding: 1px 6px;
        }
      </style>
      <div class="preview">
        <canvas id="thumb" width="160" height="90"></canvas>
        <div class="time" id="time">0:00</div>
      </div>
    `;

    const canvas = shadow.getElementById('thumb');
    const ctx = canvas.getContext('2d');
    const timeEl = shadow.getElementById('time');

    const segFrameCache = new Map();
    const playedFrameCache = new Map();
    let canvasTainted = false;
    let previewVideo = null;
    let previewFailed = false;
    let lastSeekAt = 0;
    let pendingTime = null;
    let seekTimer = null;

    let hlsPreviewIndex = null;
    let hlsPreviewLoading = false;
    let hlsPreviewFailed = false;
    let hlsFetchAbort = null;
    let hlsThumbTimer = null;
    let hlsDecoderVideo = null;

    const onTimeUpdate = () => {
      if (canvasTainted || video.readyState < 2 || video.videoWidth === 0) return;
      const bucket = Math.floor(video.currentTime / 2) * 2;
      if (playedFrameCache.has(bucket) || playedFrameCache.size >= 120) return;
      try {
        const snap = document.createElement('canvas');
        snap.width = 160;
        snap.height = 90;
        const sctx = snap.getContext('2d');
        sctx.drawImage(video, 0, 0, 160, 90);
        if (playedFrameCache.size === 0) sctx.getImageData(0, 0, 1, 1);
        playedFrameCache.set(bucket, snap);
      } catch {
        canvasTainted = true;
      }
    };
    video.addEventListener('timeupdate', onTimeUpdate);

    function ensurePreviewVideo() {
      if (previewVideo || previewFailed) return previewVideo;
      const directUrl = SB.hls.getDirectVideoUrl(video);
      if (!directUrl) {
        previewFailed = true;
        return null;
      }
      previewVideo = document.createElement('video');
      previewVideo.muted = true;
      previewVideo.preload = 'metadata';
      previewVideo.crossOrigin = 'anonymous';
      previewVideo.src = directUrl;
      previewVideo.addEventListener('seeked', () => {
        try {
          ctx.drawImage(previewVideo, 0, 0, canvas.width, canvas.height);
          canvas.style.display = 'block';
        } catch {
          canvas.style.display = 'none';
          previewFailed = true;
        }
      });
      previewVideo.addEventListener('error', () => {
        canvas.style.display = 'none';
        previewFailed = true;
      });
      return previewVideo;
    }

    async function ensureHlsPreviewIndex() {
      if (hlsPreviewIndex) return hlsPreviewIndex;
      if (hlsPreviewLoading || hlsPreviewFailed) return null;
      const hlsCandidates = [...new Set([...SB.hls.getHlsUrlsFromVideo(video), ...SB.hls.detectedMedia.hls])];
      if (!hlsCandidates.length) return null;

      hlsPreviewLoading = true;
      try {
        const ctrl = new AbortController();
        const results = await Promise.allSettled(
          hlsCandidates.map((u) => SB.hls.parseHlsPlaylistUrl(u, ctrl.signal, '360'))
        );
        let best = null;
        for (const r of results) {
          if (r.status === 'fulfilled' && (!best || r.value.totalDuration > best.totalDuration + 5)) {
            best = r.value;
          }
        }
        if (!best || !best.segments.length) {
          hlsPreviewFailed = true;
          return null;
        }
        let initBuf = null;
        const initSeg = best.segments.find((s) => s.isInit);
        if (initSeg) initBuf = await SB.hls.fetchArrayBufferWithRetry(initSeg.url, ctrl.signal, 1, initSeg.byteRange || null);
        hlsPreviewIndex = {
          segments: best.segments.filter((s) => !s.isInit),
          isFmp4: best.isFmp4,
          initBuf,
          keyCache: new Map()
        };
        return hlsPreviewIndex;
      } catch {
        hlsPreviewFailed = true;
        return null;
      } finally {
        hlsPreviewLoading = false;
      }
    }

    async function decodeBlobFrameToCanvas(blob, localOffsetSec) {
      if (!hlsDecoderVideo) {
        hlsDecoderVideo = document.createElement('video');
        hlsDecoderVideo.muted = true;
        hlsDecoderVideo.playsInline = true;
        hlsDecoderVideo.preload = 'auto';
      }
      const blobUrl = URL.createObjectURL(blob);
      try {
        await new Promise((resolve, reject) => {
          const onError = () => { cleanup(); reject(new Error('decode error')); };
          const onLoaded = () => {
            const target = Math.max(0, Math.min(localOffsetSec, Math.max(0, (hlsDecoderVideo.duration || 1) - 0.15)));
            if (target >= 1.2) hlsDecoderVideo.currentTime = target;
            else { cleanup(); resolve(); }
          };
          const onSeeked = () => { cleanup(); resolve(); };
          const cleanup = () => {
            hlsDecoderVideo.removeEventListener('loadeddata', onLoaded);
            hlsDecoderVideo.removeEventListener('seeked', onSeeked);
            hlsDecoderVideo.removeEventListener('error', onError);
          };
          hlsDecoderVideo.addEventListener('loadeddata', onLoaded);
          hlsDecoderVideo.addEventListener('seeked', onSeeked);
          hlsDecoderVideo.addEventListener('error', onError);
          hlsDecoderVideo.src = blobUrl;
        });

        const snap = document.createElement('canvas');
        snap.width = 160;
        snap.height = 90;
        snap.getContext('2d').drawImage(hlsDecoderVideo, 0, 0, 160, 90);
        return snap;
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    }

    function findSegmentIndexAt(segments, sec) {
      let lo = 0;
      let hi = segments.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const s = segments[mid];
        if (sec < s.startTime) hi = mid - 1;
        else if (sec > s.endTime) lo = mid + 1;
        else return mid;
      }
      return Math.max(0, Math.min(segments.length - 1, lo));
    }

    function requestHlsThumb(sec) {
      if (hlsPreviewIndex) {
        const segIdx = findSegmentIndexAt(hlsPreviewIndex.segments, sec);
        if (segFrameCache.has(segIdx)) {
          ctx.drawImage(segFrameCache.get(segIdx), 0, 0);
          canvas.style.display = 'block';
          canvas.style.opacity = '1';
          return;
        }
      }

      clearTimeout(hlsThumbTimer);
      hlsThumbTimer = setTimeout(async () => {
        const index = await ensureHlsPreviewIndex();
        if (!index) return;

        const segIdx = findSegmentIndexAt(index.segments, sec);
        const seg = index.segments[segIdx];
        if (!seg) return;

        if (segFrameCache.has(segIdx)) {
          ctx.drawImage(segFrameCache.get(segIdx), 0, 0);
          canvas.style.display = 'block';
          canvas.style.opacity = '1';
          return;
        }

        if (hlsFetchAbort) hlsFetchAbort.abort();
        hlsFetchAbort = new AbortController();
        const signal = hlsFetchAbort.signal;
        if (canvas.style.display === 'block') canvas.style.opacity = '0.55';

        try {
          let buf = await SB.hls.fetchArrayBufferWithRetry(seg.url, signal, 1, seg.byteRange || null);
          if (signal.aborted) return;

          if (seg.keyUrl) {
            let cryptoKey = index.keyCache.get(seg.keyUrl);
            if (!cryptoKey) {
              const keyBuf = await SB.hls.fetchArrayBufferWithRetry(seg.keyUrl, signal, 1);
              cryptoKey = await crypto.subtle.importKey('raw', keyBuf, { name: 'AES-CBC' }, false, ['decrypt']);
              index.keyCache.set(seg.keyUrl, cryptoKey);
            }
            buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: seg.iv }, cryptoKey, buf);
          }

          const mp4Blob = index.isFmp4
            ? SB.hls.assembleSeekableFmp4(index.initBuf ? [index.initBuf, buf] : [buf], seg.duration || 4)
            : await SB.hls.remuxTsBuffersToMp4([buf], seg.duration || 4);
          if (!mp4Blob || signal.aborted) return;

          const snap = await decodeBlobFrameToCanvas(mp4Blob, Math.max(0, sec - seg.startTime));
          if (signal.aborted || !snap) return;

          if (segFrameCache.size >= 100) segFrameCache.delete(segFrameCache.keys().next().value);
          segFrameCache.set(segIdx, snap);

          if (host.style.display !== 'none') {
            ctx.drawImage(snap, 0, 0);
            canvas.style.display = 'block';
            canvas.style.opacity = '1';
          }
        } catch {
          canvas.style.opacity = '1';
        }
      }, 80);
    }

    function showCachedOrDirectThumb(sec) {
      const pv = ensurePreviewVideo();
      if (pv && !previewFailed) {
        pendingTime = sec;
        const delay = Math.max(0, 100 - (Date.now() - lastSeekAt));
        clearTimeout(seekTimer);
        seekTimer = setTimeout(() => {
          if (pendingTime === null || previewFailed) return;
          lastSeekAt = Date.now();
          try { if (pv.readyState >= 1) pv.currentTime = pendingTime; } catch {}
        }, delay);
        return;
      }

      const bucket = Math.floor(sec / 2) * 2;
      if (playedFrameCache.has(bucket)) {
        ctx.drawImage(playedFrameCache.get(bucket), 0, 0);
        canvas.style.display = 'block';
        canvas.style.opacity = '1';
        return;
      }

      if (!hlsPreviewFailed) requestHlsThumb(sec);
    }

    function getSeekBarRect(videoRect) {
      if (!cleanedVideos.has(video)) {
        let root = video.parentElement;
        for (let d = 0; d < 3 && root && root !== document.body && root !== document.documentElement; d++) {
          const slider = root.querySelector(
            'media-time-slider, .vjs-progress-holder, .jw-slider-time, .plyr__progress, [role="slider"][aria-label*="Seek" i], [role="slider"][aria-label*="Time" i]'
          );
          if (slider) {
            const sr = slider.getBoundingClientRect();
            if (sr.width >= 100 && sr.height > 0) {
              return { left: sr.left, right: sr.right, top: sr.top - 16, bottom: sr.bottom + 16 };
            }
          }
          root = root.parentElement;
        }
      }
      return {
        left: videoRect.left + 16,
        right: videoRect.right - 16,
        top: videoRect.bottom - 52,
        bottom: videoRect.bottom + 4
      };
    }

    const prewarmHlsIndex = () => {
      setTimeout(() => { ensureHlsPreviewIndex().catch(() => {}); }, 600);
    };
    if (video.readyState >= 1) prewarmHlsIndex();
    else video.addEventListener('loadedmetadata', prewarmHlsIndex, { once: true });

    const destroyPreview = () => {
      clearTimeout(seekTimer);
      clearTimeout(hlsThumbTimer);
      if (hlsFetchAbort) hlsFetchAbort.abort();
      window.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseleave', onLeave);
      video.removeEventListener('timeupdate', onTimeUpdate);
      // Release detached <video> hardware decoder buffers
      for (const v of [previewVideo, hlsDecoderVideo]) {
        if (v) {
          try { v.pause(); v.removeAttribute('src'); v.load(); } catch {}
        }
      }
      previewVideo = null;
      hlsDecoderVideo = null;
      segFrameCache.clear();
      playedFrameCache.clear();
      host.remove();
      activeCleanups.delete(cleanupEntry);
    };
    const cleanupEntry = { video, destroy: destroyPreview };
    activeCleanups.add(cleanupEntry);

    const onLeave = () => { host.style.display = 'none'; };

    const onMove = (e) => {
      // Auto-cleanup on SPA video removal (prevents listener & canvas memory leaks!)
      if (!video.isConnected) {
        destroyPreview();
        return;
      }
      if (!getSettings().showVideoTools || !Number.isFinite(video.duration) || video.duration <= 0) {
        host.style.display = 'none';
        return;
      }
      const r = video.getBoundingClientRect();
      if (r.width < 200 || r.height < 120) {
        host.style.display = 'none';
        return;
      }
      const bar = getSeekBarRect(r);
      if (e.clientY < bar.top || e.clientY > bar.bottom || e.clientX < bar.left - 8 || e.clientX > bar.right + 8) {
        host.style.display = 'none';
        return;
      }
      const ratio = Math.max(0, Math.min(1, (e.clientX - bar.left) / Math.max(1, bar.right - bar.left)));
      const hoverSec = ratio * video.duration;

      host.style.left = `${Math.max(r.left + 86, Math.min(r.right - 86, e.clientX))}px`;
      host.style.top = `${Math.max(110, bar.top - 6)}px`;
      host.style.display = 'block';
      timeEl.textContent = SB.formatDuration(hoverSec) || '0:00';
      showCachedOrDirectThumb(hoverSec);
    };

    window.addEventListener('mousemove', onMove, { passive: true });
    document.addEventListener('mouseleave', onLeave);
  }

  function showVideoHud(video, text) {
    if (!video || !video.isConnected) return;
    let hud = document.getElementById('sb-video-hud');
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'sb-video-hud';
      hud.dataset.sbVideoTools = '1';
      hud.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;transition:opacity 0.15s ease;';
      document.documentElement.appendChild(hud);
    }
    const r = video.getBoundingClientRect();
    hud.style.left = `${r.left + r.width / 2}px`;
    hud.style.top = `${r.top + Math.min(64, r.height * 0.22)}px`;
    hud.style.transform = 'translateX(-50%)';
    hud.style.opacity = '1';
    hud.style.background = 'rgba(15, 23, 42, 0.88)';
    hud.style.color = '#f8fafc';
    hud.style.border = '1px solid rgba(148, 163, 184, 0.4)';
    hud.style.borderRadius = '8px';
    hud.style.padding = '5px 12px';
    hud.style.font = '600 13px/1.3 system-ui, -apple-system, sans-serif';
    hud.textContent = text;
    clearTimeout(hud.__sbTimer);
    hud.__sbTimer = setTimeout(() => { hud.style.opacity = '0'; }, 750);
  }

  function seekVideoBy(video, deltaSec) {
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const next = Math.max(0, Math.min(video.duration, (video.currentTime || 0) + deltaSec));
    video.currentTime = next;
    const sign = deltaSec > 0 ? `+${deltaSec}s` : `${deltaSec}s`;
    showVideoHud(video, `${deltaSec > 0 ? '⏩' : '⏪'} ${sign} (${SB.formatDuration(next) || '0:00'})`);
  }

  function findActiveVideoInFrame() {
    const videos = [...document.querySelectorAll('video')].filter((v) => {
      const r = v.getBoundingClientRect();
      return r.width >= 150 && r.height >= 90 && Number.isFinite(v.duration) && v.duration > 0;
    });
    if (!videos.length) return null;
    return videos.find((v) => !v.paused) ||
      videos.sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0];
  }

  function hasVisibleVideoIframe() {
    const vh = window.innerHeight || 800;
    for (const f of document.querySelectorAll('iframe')) {
      const r = f.getBoundingClientRect();
      if (r.width >= 250 && r.height >= 150 && r.bottom > 0 && r.top < vh) return true;
    }
    return false;
  }

  function runVideoKeyAction(video, key, code, shiftKey) {
    if (!video) return false;
    const step = shiftKey ? 30 : 10;

    if (key === 'ArrowLeft' || key === 'j' || key === 'J') {
      seekVideoBy(video, -step);
      return true;
    }
    if (key === 'ArrowRight' || key === 'l' || key === 'L') {
      seekVideoBy(video, step);
      return true;
    }
    if (key === 'k' || key === 'K' || key === ' ' || code === 'Space') {
      if (video.paused) {
        video.play().catch(() => {});
        showVideoHud(video, '▶ Play');
      } else {
        video.pause();
        showVideoHud(video, '⏸ Pause');
      }
      return true;
    }
    if (key === 'm' || key === 'M') {
      video.muted = !video.muted;
      showVideoHud(video, video.muted ? '🔇 Muted' : '🔊 Unmuted');
      return true;
    }
    if (key === 'f' || key === 'F') {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else (video.requestFullscreen ? video.requestFullscreen() : Promise.resolve()).catch(() => {});
      return true;
    }
    return false;
  }

  function installKeyboardSeekShortcuts() {
    if (keyboardSeekInstalled) return;
    keyboardSeekInstalled = true;

    window.addEventListener('keydown', (e) => {
      if (!isActive() || e.ctrlKey || e.metaKey || e.altKey) return;

      const key = e.key;
      const code = e.code;
      const isSupportedKey =
        key === 'ArrowLeft' || key === 'ArrowRight' ||
        key === 'j' || key === 'J' || key === 'l' || key === 'L' ||
        key === 'k' || key === 'K' || key === ' ' || code === 'Space' ||
        key === 'm' || key === 'M' || key === 'f' || key === 'F';
      if (!isSupportedKey) return;

      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) {
        return;
      }
      if ((key === ' ' || code === 'Space') && active && (active.tagName === 'BUTTON' || active.tagName === 'A')) {
        return;
      }
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (path.some((n) => n && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT'))) {
        return;
      }

      const video = findActiveVideoInFrame();
      if (video) {
        e.preventDefault();
        e.stopImmediatePropagation();
        runVideoKeyAction(video, key, code, e.shiftKey);
        return;
      }

      if (window === window.top && hasVisibleVideoIframe()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        chrome.runtime.sendMessage({ type: 'RELAY_VIDEO_KEY', key, code, shiftKey: e.shiftKey }).catch(() => {});
      }
    }, true);
  }

  const SOURCE_CTRL_RE = /\b(source|server|mirror|quality|resolution|stream)\b/i;

  function inferSourceLabel(rawLabel, url, type, index) {
    let label = (rawLabel || '').trim();
    if (/^\d{3,4}$/.test(label)) label = `${label}p`;
    if (label && label.length <= 28) return label;

    const urlStr = String(url || '');
    const resMatch = urlStr.match(/(?:^|[^\d])(4k|2160|1440|1080|720|480|360|240)p?(?:[^\d]|$)/i);
    const resTag = resMatch ? (resMatch[1].toLowerCase() === '4k' ? '4K' : `${resMatch[1]}p`) : '';
    const extMatch = urlStr.match(/\.(mp4|webm|m4v|ogg|ogv)(?:[?#]|$)/i);
    const typeTag = (extMatch && extMatch[1].toUpperCase()) ||
      (/webm/i.test(type || '') ? 'WebM' : /mp4/i.test(type || '') ? 'MP4' : '');

    if (resTag && typeTag) return `${resTag} ${typeTag}`;
    if (resTag) return resTag;
    if (typeTag) return `${typeTag} #${index + 1}`;
    return `Source ${index + 1}`;
  }

  function resolveHttpUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || s.startsWith('blob:') || s.startsWith('mediastream:') || s.startsWith('javascript:')) return '';
    try {
      const u = new URL(s, location.href).href;
      return (u.startsWith('http://') || u.startsWith('https://')) ? u : '';
    } catch {
      return '';
    }
  }

  function isDirectlyPlayableUrl(url, type = '', video = null) {
    if (!url) return false;
    const t = (type || '').toLowerCase();
    if (t.includes('mpegurl') || t.includes('dash')) return false;
    if (/(?:\.m3u8(?:[/?#&]|$)|\.mpd(?:[/?#&]|$)|[?&](?:format|type)=m3u8)/i.test(url)) return false;
    if (video && t && typeof video.canPlayType === 'function') {
      return video.canPlayType(t) !== '';
    }
    return true;
  }

  function collectVideoSources(video) {
    const sources = [];
    const seenUrls = new Set();
    const seenLabels = new Set();
    const curUrl = resolveHttpUrl(video.currentSrc || video.getAttribute('src') || '');

    // 1. Multiple <source> children inside <video>
    const sourceEls = [...video.querySelectorAll('source[src]')];
    sourceEls.forEach((s, idx) => {
      const url = resolveHttpUrl(s.src || s.getAttribute('src') || '');
      const type = (s.getAttribute('type') || '').toLowerCase();
      if (!url || seenUrls.has(url) || !isDirectlyPlayableUrl(url, type, video)) return;
      seenUrls.add(url);
      const rawLabel = s.getAttribute('label') || s.getAttribute('title') ||
        s.getAttribute('data-label') || s.getAttribute('data-res') ||
        s.getAttribute('data-quality') || s.getAttribute('res') || s.getAttribute('size') || '';
      const label = inferSourceLabel(rawLabel, url, type, idx);
      sources.push({
        id: `src:${url}`,
        label,
        kind: 'direct',
        url,
        active: Boolean(curUrl && curUrl === url)
      });
    });

    // 2. Original player's DOM source / server / quality controls
    if (sources.length < 2) {
      const roots = [];
      let r = video.parentElement;
      for (let depth = 0; depth < 3 && r && r !== document.documentElement; depth++) {
        roots.push(r);
        if (r === document.body) break;
        r = r.parentElement;
      }
      if (window !== window.top && document.body && !roots.includes(document.body)) {
        roots.push(document.body);
      }

      // 2a. Check original <select> source/server/quality dropdowns
      for (const root of roots) {
        const selects = root.querySelectorAll('select');
        for (const sel of selects) {
          if (sel.closest('[data-sb-video-tools="1"]')) continue;
          const hint = `${sel.id || ''} ${sel.name || ''} ${sel.className || ''} ${sel.getAttribute('aria-label') || ''}`;
          if (!SOURCE_CTRL_RE.test(hint) || sel.options.length < 2) continue;
          const opts = [...sel.options]
            .map((opt) => ({
              id: `sel:${opt.value}:${opt.textContent.trim()}`,
              label: (opt.textContent || opt.value || '').trim().slice(0, 28),
              kind: 'dom-select',
              selectEl: sel,
              value: opt.value,
              active: opt.selected
            }))
            .filter((o) => o.label);
          if (opts.length >= 2) {
            sources.push(...opts);
            break;
          }
        }
        if (sources.length >= 2) break;
      }

      // 2b. Check known player source/server/quality button groups
      if (sources.length < 2) {
        const groupSelectors = [
          'media-quality-radio',
          '.vjs-resolution-button .vjs-menu-item',
          '.vjs-quality-selector .vjs-menu-item',
          '.vjs-source-selector .vjs-menu-item',
          '.plyr__menu__container [data-plyr="quality"]',
          '.mirror-option',
          '.server-option',
          '.server-item',
          '.source-option',
          '[data-server]',
          '[data-mirror]',
          '[data-source-url]',
          '[data-video-url]',
          '[data-quality]',
          '[data-res]'
        ];

        for (const root of roots) {
          for (const sel of groupSelectors) {
            const els = [...root.querySelectorAll(sel)].filter((el) => {
              if (el === video || el.tagName === 'SOURCE' || el.tagName === 'VIDEO') return false;
              if (el.closest('[data-sb-video-tools="1"]')) return false;
              const txt = (el.getAttribute('label') || el.getAttribute('data-label') || el.textContent || '').trim();
              return txt.length >= 1 && txt.length <= 32;
            });
            if (els.length < 2) continue;

            const picked = [];
            for (const el of els) {
              const rawLabel = (el.getAttribute('label') || el.getAttribute('data-label') ||
                el.getAttribute('data-res') || el.getAttribute('data-quality') || el.textContent || '').trim();
              const label = /^\d{3,4}$/.test(rawLabel) ? `${rawLabel}p` : rawLabel.slice(0, 28);
              if (!label || seenLabels.has(label.toLowerCase())) continue;
              seenLabels.add(label.toLowerCase());

              const cls = typeof el.className === 'string' ? el.className : '';
              const active = /\b(active|selected|current|vjs-selected)\b/i.test(cls) ||
                el.getAttribute('aria-checked') === 'true' ||
                el.getAttribute('aria-pressed') === 'true' ||
                el.hasAttribute('data-checked') ||
                el.hasAttribute('data-active');

              picked.push({
                id: `dom:${sel}:${label}`,
                label,
                kind: 'dom-click',
                el,
                active
              });
            }
            if (picked.length >= 2) {
              sources.push(...picked);
              break;
            }
          }
          if (sources.length >= 2) break;
        }
      }
    }

    // 3. Fallback: multiple sniffed direct MP4/WebM URLs in the frame
    if (sources.length < 2 && SB.hls.detectedMedia.direct.length >= 2) {
      SB.hls.detectedMedia.direct.forEach((raw, idx) => {
        const url = resolveHttpUrl(raw);
        if (!url || seenUrls.has(url) || !isDirectlyPlayableUrl(url, '', video)) return;
        seenUrls.add(url);
        sources.push({
          id: `sniff:${url}`,
          label: inferSourceLabel('', url, '', idx),
          kind: 'direct',
          url,
          active: Boolean(curUrl && curUrl === url)
        });
      });
    }

    return sources;
  }

  function switchVideoSource(video, item, flashMsg) {
    if (!video || !item) return;

    if (item.kind === 'dom-click' && item.el) {
      try {
        item.el.click();
        showVideoHud(video, `Source: ${item.label}`);
        if (flashMsg) flashMsg(`Switched to ${item.label}`);
      } catch {
        if (flashMsg) flashMsg('Source switch failed');
      }
      return;
    }

    if (item.kind === 'dom-select' && item.selectEl) {
      try {
        item.selectEl.value = item.value;
        item.selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        showVideoHud(video, `Source: ${item.label}`);
        if (flashMsg) flashMsg(`Switched to ${item.label}`);
      } catch {
        if (flashMsg) flashMsg('Source switch failed');
      }
      return;
    }

    if (item.kind === 'direct' && item.url) {
      const wasPaused = video.paused;
      const prevTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const prevRate = video.playbackRate || 1;
      const prevMuted = video.muted;
      const prevVol = video.volume;

      const onReady = () => {
        clearTimeout(restoreTimer);
        try {
          video.playbackRate = prevRate;
          video.muted = prevMuted;
          video.volume = prevVol;
          if (prevTime > 0.5 && Number.isFinite(video.duration) && video.duration > 1) {
            video.currentTime = Math.min(prevTime, Math.max(0, video.duration - 0.5));
          }
          if (!wasPaused) video.play().catch(() => {});
        } catch {}
      };
      const restoreTimer = setTimeout(() => {
        video.removeEventListener('loadedmetadata', onReady);
      }, 4500);

      video.addEventListener('loadedmetadata', onReady, { once: true });
      video.src = item.url;
      video.load();
      showVideoHud(video, `Source: ${item.label}`);
      if (flashMsg) flashMsg(`Switched to ${item.label}`);
    }
  }

  function isYoutubeShortsVideo(video, isYoutubePlayer) {
    if (!isYoutubePlayer) return false;
    if (/^\/shorts(?:\/|$)/i.test(location.pathname)) return true;
    return Boolean(video.closest?.('ytd-shorts, ytd-reel-video-renderer, #shorts-player, .shorts-player'));
  }

  function applyToolBarLayout(host, wrapEl, video, isYoutubePlayer) {
    const isShorts = isYoutubeShortsVideo(video, isYoutubePlayer);
    const rect = video.getBoundingClientRect();
    const isNarrow = isShorts || (rect.width > 0 && rect.width < 520);

    if (isShorts) {
      // YouTube Shorts has top Play/Volume/Menu controls (~48-56px) and a narrow 9:16 frame.
      host.style.cssText = 'position:absolute;top:56px;left:8px;right:8px;z-index:2147483646;pointer-events:none;';
    } else if (isYoutubePlayer) {
      host.style.cssText = 'position:absolute;top:10px;left:12px;right:56px;z-index:2147483646;pointer-events:none;';
    } else {
      host.style.cssText = 'position:absolute;top:8px;left:8px;right:8px;z-index:2147483646;pointer-events:none;';
    }

    if (wrapEl) {
      wrapEl.classList.toggle('compact', isNarrow);
      wrapEl.classList.toggle('shorts', isShorts);
    }
  }

  function attachVideoToolBar(video) {
    if (!getSettings().showVideoTools || !video.parentElement) return;
    const rect = video.getBoundingClientRect();
    if (rect.width < 180 || rect.height < 120) return;

    const playerRoot = video.closest?.('.html5-video-player, .video-js, .plyr, .jwplayer, media-player');
    const isYoutubePlayer = Boolean(playerRoot && playerRoot.classList.contains('html5-video-player')) ||
      SB.isDomainMatch(SB.HOSTNAME, 'youtube.com') || SB.isDomainMatch(SB.HOSTNAME, 'youtube-nocookie.com');

    const existing = videoToolHosts.get(video);
    if (existing && existing.isConnected) {
      applyToolBarLayout(existing, existing.shadowRoot?.getElementById('wrap'), video, isYoutubePlayer);
      return;
    }

    const parent = playerRoot || video.parentElement;
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';

    const host = document.createElement('div');
    host.dataset.sbVideoTools = '1';
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick']) {
      host.addEventListener(ev, (e) => e.stopPropagation());
    }
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        .wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; pointer-events: none; max-width: 100%; }
        .wrap.shorts { align-items: center; }
        .bar {
          display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px;
          max-width: 100%; box-sizing: border-box; pointer-events: auto;
          background: rgba(15, 23, 42, 0.84); border: 1px solid rgba(148, 163, 184, 0.35);
          border-radius: 7px; padding: 3px 5px; opacity: 0.32; transition: opacity 0.15s ease;
          font: 11px/1.2 system-ui, -apple-system, sans-serif; backdrop-filter: blur(4px);
        }
        .wrap.shorts .bar { justify-content: center; }
        .wrap.compact .bar { gap: 3px; padding: 3px 4px; }
        .wrap.compact button, .wrap.compact select { padding: 2px 5px; font-size: 10px; }
        .wrap:hover .bar, .wrap:focus-within .bar, .wrap.open .bar { opacity: 1; }
        button, select {
          background: #1e293b; color: #f8fafc; border: 1px solid #475569;
          border-radius: 5px; padding: 3px 7px; font-size: 11px; font-weight: 600; cursor: pointer;
        }
        select { padding: 2px 4px; }
        select[hidden] { display: none; }
        #src-sel { max-width: 115px; text-overflow: ellipsis; }
        button:hover, select:hover { border-color: #3b82f6; }
        button:hover { background: #2563eb; }
        button.active { background: #0d9488; border-color: #14b8a6; }
        .msg { color: #fde68a; font-size: 10px; padding: 0 4px; max-width: 140px; }
        .clip-panel {
          display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
          max-width: 100%; box-sizing: border-box; pointer-events: auto;
          background: rgba(15, 23, 42, 0.94); border: 1px solid rgba(148, 163, 184, 0.4);
          border-radius: 7px; padding: 5px 6px; font: 11px/1.2 system-ui, -apple-system, sans-serif;
          color: #e2e8f0; backdrop-filter: blur(4px);
        }
        .clip-panel[hidden] { display: none; }
        .clip-panel input {
          width: 48px; background: #0f172a; color: #f8fafc; border: 1px solid #475569;
          border-radius: 4px; padding: 2px 4px; font-size: 11px; text-align: center;
          font-family: ui-monospace, SFMono-Regular, monospace;
        }
      </style>
      <div class="wrap" id="wrap">
        <div class="bar">
          <button id="back10-btn" type="button" title="Seek back 10s (← / J)">-10s</button>
          <button id="fwd10-btn" type="button" title="Seek forward 10s (→ / L)">+10s</button>
          <button id="clean-btn" type="button" title="Strip hostile player UI &amp; click-ads">Clean</button>
          <button id="enhance-btn" type="button" title="GPU video enhancement (Off → Sharp → Vivid → Bright)">Enhance</button>
          <button id="pip-btn" type="button" title="Picture-in-Picture">PiP</button>
          <button id="clip-btn" type="button" title="Select Start/End segment range">Clip</button>
          <select id="src-sel" title="Switch video source" hidden></select>
          <select id="qual-sel" title="Download Quality or Lossless Audio (.m4a)">
            <option value="best">Best</option>
            <option value="1080">1080p</option>
            <option value="720">720p</option>
            <option value="480">480p</option>
            <option value="360">360p</option>
            <option value="audio-m4a">Audio (.m4a)</option>
          </select>
          <button id="dl-btn" type="button" title="Download video">Download</button>
          <span id="msg" class="msg" hidden></span>
        </div>
        <div class="clip-panel" id="clip-panel" hidden>
          <button id="set-in-btn" type="button" title="Set Start to current video time">In</button>
          <input id="clip-in" type="text" placeholder="0:00" />
          <span>–</span>
          <input id="clip-out" type="text" placeholder="Full" />
          <button id="set-out-btn" type="button" title="Set End to current video time">Out</button>
          <button id="clip-full-btn" type="button" title="Reset to full video">Full</button>
        </div>
      </div>
    `;

    const wrapEl = shadow.getElementById('wrap');
    applyToolBarLayout(host, wrapEl, video, isYoutubePlayer);
    const back10Btn = shadow.getElementById('back10-btn');
    const fwd10Btn = shadow.getElementById('fwd10-btn');
    const cleanBtn = shadow.getElementById('clean-btn');
    const enhanceBtn = shadow.getElementById('enhance-btn');
    const pipBtn = shadow.getElementById('pip-btn');
    const clipBtn = shadow.getElementById('clip-btn');
    const srcSel = shadow.getElementById('src-sel');
    const qualSel = shadow.getElementById('qual-sel');
    const dlBtn = shadow.getElementById('dl-btn');
    const msgEl = shadow.getElementById('msg');
    const clipPanel = shadow.getElementById('clip-panel');
    const clipInInput = shadow.getElementById('clip-in');
    const clipOutInput = shadow.getElementById('clip-out');
    const setInBtn = shadow.getElementById('set-in-btn');
    const setOutBtn = shadow.getElementById('set-out-btn');
    const clipFullBtn = shadow.getElementById('clip-full-btn');

    const st = getSettings();
    clipInInput.value = st.hlsStartTime || '';
    clipOutInput.value = st.hlsEndTime || '';
    qualSel.value = st.preferredHlsQuality || 'best';

    const flashMsg = (text) => {
      msgEl.textContent = text;
      msgEl.hidden = false;
      clearTimeout(host.__sbMsgTimer);
      host.__sbMsgTimer = setTimeout(() => { msgEl.hidden = true; }, 2600);
    };

    const updateClipBtnLabel = () => {
      const s = clipInInput.value.trim();
      const e = clipOutInput.value.trim();
      if (s || e) {
        clipBtn.textContent = `Clip ${s || '0:00'}–${e || 'End'}`;
        clipBtn.classList.add('active');
      } else {
        clipBtn.textContent = 'Clip';
        clipBtn.classList.remove('active');
      }
    };
    updateClipBtnLabel();

    const saveClipRange = () => {
      const s = clipInInput.value.trim();
      const e = clipOutInput.value.trim();
      if (SB.settings) {
        SB.settings.hlsStartTime = s;
        SB.settings.hlsEndTime = e;
      }
      chrome.storage.local.set({ hlsStartTime: s, hlsEndTime: e }).catch(() => {});
      updateClipBtnLabel();
    };

    qualSel.addEventListener('click', (e) => e.stopPropagation());
    qualSel.addEventListener('change', (e) => {
      e.stopPropagation();
      if (SB.settings) SB.settings.preferredHlsQuality = qualSel.value;
      chrome.storage.local.set({ preferredHlsQuality: qualSel.value }).catch(() => {});
    });

    // Dynamic Source Selector — only shown when original player exposes >= 2 sources
    let currentSources = [];
    let lastSourceSig = '';

    const refreshSourceSelector = () => {
      if (!video.isConnected) return;
      const list = collectVideoSources(video);
      if (list.length < 2) {
        srcSel.hidden = true;
        currentSources = [];
        lastSourceSig = '';
        return;
      }

      const sig = list.map((s) => `${s.id}|${s.label}|${s.active ? 1 : 0}`).join(';;');
      if (sig === lastSourceSig) {
        srcSel.hidden = false;
        return;
      }
      lastSourceSig = sig;
      currentSources = list;

      srcSel.textContent = '';
      let activeIdx = 0;
      list.forEach((item, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = item.label;
        if (item.active) activeIdx = idx;
        srcSel.appendChild(opt);
      });
      srcSel.selectedIndex = activeIdx;
      srcSel.hidden = false;
    };

    srcSel.addEventListener('click', (e) => e.stopPropagation());
    srcSel.addEventListener('change', (e) => {
      e.stopPropagation();
      const idx = parseInt(srcSel.value, 10);
      const chosen = currentSources[idx];
      if (chosen) switchVideoSource(video, chosen, flashMsg);
    });

    refreshSourceSelector();
    const onMetaSources = () => refreshSourceSelector();
    const onMediaDetectedSources = () => refreshSourceSelector();
    const onBarEnterSources = () => refreshSourceSelector();
    video.addEventListener('loadedmetadata', onMetaSources);
    window.addEventListener('shieldblock:media-detected', onMediaDetectedSources);
    wrapEl.addEventListener('mouseenter', onBarEnterSources);

    const srcObs = new MutationObserver(() => refreshSourceSelector());
    srcObs.observe(video, { childList: true });

    const barCleanupEntry = {
      video,
      destroy: () => {
        srcObs.disconnect();
        video.removeEventListener('loadedmetadata', onMetaSources);
        window.removeEventListener('shieldblock:media-detected', onMediaDetectedSources);
        wrapEl.removeEventListener('mouseenter', onBarEnterSources);
        host.remove();
        activeCleanups.delete(barCleanupEntry);
      }
    };
    activeCleanups.add(barCleanupEntry);

    clipBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clipPanel.hidden = !clipPanel.hidden;
      wrapEl.classList.toggle('open', !clipPanel.hidden);
    });

    setInBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clipInInput.value = SB.formatDuration(Math.floor(video.currentTime || 0)) || '0:00';
      saveClipRange();
    });

    setOutBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clipOutInput.value = SB.formatDuration(Math.floor(video.currentTime || 0)) || '0:00';
      saveClipRange();
    });

    clipFullBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clipInInput.value = '';
      clipOutInput.value = '';
      saveClipRange();
    });

    clipInInput.addEventListener('change', saveClipRange);
    clipOutInput.addEventListener('change', saveClipRange);
    clipPanel.addEventListener('click', (e) => e.stopPropagation());
    clipPanel.addEventListener('keydown', (e) => e.stopPropagation());

    back10Btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); seekVideoBy(video, -10); });
    fwd10Btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); seekVideoBy(video, 10); });

    if (cleanedVideos.has(video)) {
      cleanBtn.textContent = 'Clean ✓';
      cleanBtn.classList.add('active');
    }

    cleanBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      manualCleanActive = true;
      const stripped = activateCleanPlayer(video);
      cleanBtn.textContent = 'Clean ✓';
      cleanBtn.classList.add('active');
      flashMsg(stripped > 0 ? `Cleaned (${stripped} layers removed)` : 'Clean player active');
    });

    const syncEnhanceBtn = (mode) => {
      const m = Object.prototype.hasOwnProperty.call(ENHANCE_MODES, mode) ? mode : 'off';
      enhanceBtn.textContent = ENHANCE_MODES[m].label;
      enhanceBtn.classList.toggle('active', m !== 'off');
    };
    syncEnhanceBtn(video.dataset.sbEnhance || st.videoEnhanceMode || 'off');

    enhanceBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cur = video.dataset.sbEnhance || getSettings().videoEnhanceMode || 'off';
      const next = ENHANCE_ORDER[(ENHANCE_ORDER.indexOf(cur) + 1) % ENHANCE_ORDER.length];
      applyVideoEnhance(video, next);
      syncEnhanceBtn(next);
      if (SB.settings) SB.settings.videoEnhanceMode = next;
      chrome.storage.local.set({ videoEnhanceMode: next }).catch(() => {});
      showVideoHud(video, ENHANCE_MODES[next].hud);
      flashMsg(ENHANCE_MODES[next].hud);
    });

    pipBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        video.disablePictureInPicture = false;
        if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
        else if (document.pictureInPictureEnabled) await video.requestPictureInPicture();
        else flashMsg('PiP unavailable');
      } catch {
        flashMsg('Play video first');
      }
    });

    let activeHlsTaskId = null;
    let activeRecorder = null;

    dlBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();

      if (activeRecorder && activeRecorder.state !== 'inactive') {
        activeRecorder.stop();
        activeRecorder = null;
        return;
      }

      if (activeHlsTaskId) {
        const task = SB.hls.hlsTasks.get(activeHlsTaskId);
        if (task && task.status === 'downloading') {
          SB.hls.pauseHlsTask(activeHlsTaskId);
          dlBtn.textContent = 'Resume';
          flashMsg('Paused — resume here or in Popup');
          return;
        }
        if (task && task.status === 'paused') {
          dlBtn.textContent = `DL ${task.progress}%`;
          SB.hls.resumeHlsTask(activeHlsTaskId);
          return;
        }
        activeHlsTaskId = null;
      }

      const selectedQuality = qualSel.value || getSettings().preferredHlsQuality || 'best';
      const wantAudioM4a = selectedQuality === 'audio-m4a';

      // Fast-path for YouTube via the Rust native host (10x fragments, .m4a, 1080p/4K + Clip In-Out)
      if (SB.isDomainMatch(SB.HOSTNAME, 'youtube.com') || SB.isDomainMatch(SB.HOSTNAME, 'youtu.be')) {
        let nativeErr = '';
        try {
          const sender = await SB.hls.getSenderInfo();
          const baseTitle = (sender.tabTitle || document.title || 'YouTube Video').replace(/\s*-\s*YouTube$/i, '').trim();
          const nativeRes = await chrome.runtime.sendMessage({
            type: 'BG_NATIVE_YTDLP_START',
            url: location.href,
            baseTitle,
            preferredQuality: selectedQuality,
            startTime: clipInInput.value.trim(),
            endTime: clipOutInput.value.trim()
          });
          if (nativeRes && nativeRes.ok) {
            flashMsg(wantAudioM4a ? 'Downloading .m4a via Rust native host...' : 'Downloading via Rust native host...');
            return;
          }
          nativeErr = nativeRes?.error || `No response from SW (${JSON.stringify(nativeRes)})`;
        } catch (err) {
          nativeErr = err?.message || String(err);
        }
        // Surface exact error in Downloads tab instead of silently falling back to slow Live Rec
        await SB.hls.upsertDownloadRecord({
          id: `ytdlp_err_${Date.now()}`,
          type: 'ytdlp',
          filename: (document.title || 'YouTube Video').replace(/\s*-\s*YouTube$/i, '').trim(),
          url: location.href,
          status: 'error',
          progress: 0,
          speedMBps: 0,
          detail: nativeErr,
          createdAt: Date.now()
        });
        flashMsg(`Rust native host error: ${nativeErr}`);
        return;
      }

      // Trigger synchronous MAIN-world media scan (PerformanceResourceTiming + direct streams)
      try { window.dispatchEvent(new CustomEvent('shieldblock:scan-media')); } catch {}

      // 0. If user selected Audio (.m4a), prioritize sniffed direct audio stream (e.g. YouTube/DASH audio/mp4)
      //    and download 10x in parallel via the background Offscreen Worker!
      if (wantAudioM4a) {
        const audioList = SB.hls.detectedMedia.audio || [];
        const bestAudio = [...audioList].reverse().find((a) => a.ext === 'm4a') || audioList[audioList.length - 1];
        if (bestAudio) {
          try {
            const sender = await SB.hls.getSenderInfo();
            const baseTitle = video.getAttribute('title') || video.getAttribute('aria-label') || sender.tabTitle || document.title || SB.HOSTNAME;
            const res = await chrome.runtime.sendMessage({
              type: 'BG_HLS_START',
              mode: 'range',
              ext: bestAudio.ext,
              url: bestAudio.url,
              baseTitle,
              preferredQuality: 'audio-m4a'
            });
            if (res && res.ok) {
              flashMsg(`Downloading .${bestAudio.ext} audio (10x parallel)...`);
              return;
            }
          } catch {}
        }
      }

      // 1. Direct http(s) video src (skip if user specifically asked for audio-only and HLS is available)
      const directUrl = SB.hls.getDirectVideoUrl(video);
      if (directUrl && !wantAudioM4a) {
        try {
          await SB.hls.getSenderInfo();
          const fname = SB.hls.safeFilename('mp4', '', video);
          const res = await chrome.runtime.sendMessage({ type: 'DOWNLOAD_VIDEO', url: directUrl, filename: fname });
          flashMsg(res && res.ok ? 'Downloading...' : (res?.error || 'Download failed'));
        } catch {
          flashMsg('Download failed');
        }
        return;
      }

      // 2. Real Blob file (non-MediaSource)
      const curSrc = video.currentSrc || video.getAttribute('src') || '';
      if (curSrc.startsWith('blob:') && SB.hls.detectedMedia.blobFiles.has(curSrc)) {
        await SB.hls.getSenderInfo();
        const fname = SB.hls.safeFilename('mp4', '', video);
        SB.hls.triggerBlobDownload(curSrc, fname);
        SB.hls.upsertDownloadRecord({
          id: `blob_${Date.now()}`,
          type: 'direct',
          filename: fname,
          url: curSrc,
          status: 'completed',
          progress: 100,
          speedMBps: 0,
          detail: 'Saved blob',
          createdAt: Date.now()
        });
        flashMsg('Downloading blob...');
        return;
      }

      // 3. HLS .m3u8 stream -> run in background Offscreen Worker (survives tab close/navigation!)
      const hlsCandidates = [...new Set([...SB.hls.getHlsUrlsFromVideo(video), ...SB.hls.detectedMedia.hls])];
      if (hlsCandidates.length > 0) {
        const hlsUrl = hlsCandidates[hlsCandidates.length - 1];
        try {
          const sender = await SB.hls.getSenderInfo();
          const baseTitle = video.getAttribute('title') || video.getAttribute('aria-label') || sender.tabTitle || document.title || SB.HOSTNAME;
          const res = await chrome.runtime.sendMessage({
            type: 'BG_HLS_START',
            url: hlsUrl,
            candidateUrls: hlsCandidates,
            baseTitle,
            preferredQuality: qualSel.value || getSettings().preferredHlsQuality || 'best',
            startTime: clipInInput.value.trim(),
            endTime: clipOutInput.value.trim()
          });
          if (res && res.ok) {
            flashMsg('Downloading in background (see Downloads tab)');
            return;
          }
        } catch {}
        // Fallback to in-page MediaRecorder if background start failed
        activeRecorder = SB.hls.startVideoRecorder(video, dlBtn, flashMsg, wantAudioM4a);
        return;
      }

      // 4. Sniffed direct .mp4/.webm
      if (!wantAudioM4a && SB.hls.detectedMedia.direct.length > 0) {
        const sniffedUrl = SB.hls.detectedMedia.direct[SB.hls.detectedMedia.direct.length - 1];
        try {
          const res = await chrome.runtime.sendMessage({ type: 'DOWNLOAD_VIDEO', url: sniffedUrl });
          if (res && res.ok) {
            flashMsg('Downloading video...');
            return;
          }
        } catch {}
      }

      // 5. Fallback: MediaRecorder (audio-only when Audio .m4a is selected!)
      activeRecorder = SB.hls.startVideoRecorder(video, dlBtn, flashMsg, wantAudioM4a);
    });

    parent.appendChild(host);
    videoToolHosts.set(video, host);
  }

  function pruneDisconnectedPreviews() {
    for (const entry of [...activeCleanups]) {
      if (!entry.video || !entry.video.isConnected) {
        entry.destroy();
      }
    }
  }

  function removeAllVideoToolBars() {
    for (const entry of [...activeCleanups]) entry.destroy();
    for (const host of document.querySelectorAll('[data-sb-video-tools="1"]')) host.remove();
  }

  function enhanceAllVideos() {
    pruneDisconnectedPreviews();
    const st = getSettings();
    const videos = document.querySelectorAll('video');
    if (window === window.top && hasVisibleVideoIframe()) {
      installKeyboardSeekShortcuts();
    }
    if (!videos.length) return;

    for (const video of videos) {
      if (st.defaultMuteVideo && !mutedOnce.has(video)) {
        mutedOnce.add(video);
        video.defaultMuted = true;
        video.muted = true;
      }

      if (st.forceVideoControls) {
        enforceControlsOnVideo(video);
        unblockVideoBottomControls(video);
        if (!controlsObserved.has(video)) {
          controlsObserved.add(video);
          const attrObs = new MutationObserver(() => {
            if (!video.isConnected) {
              attrObs.disconnect();
              return;
            }
            if (isActive() && getSettings().forceVideoControls) enforceControlsOnVideo(video);
          });
          attrObs.observe(video, { attributes: true, attributeFilter: ['controls', 'controlslist', 'disablepictureinpicture'] });
        }
      }

      if (!playObserved.has(video)) {
        playObserved.add(video);
        video.addEventListener('play', () => {
          if (!isActive()) return;
          setTimeout(() => {
            if (getSettings().videoClickGuard && SB.scanVideoAdOverlays) SB.scanVideoAdOverlays(false);
            if (getSettings().forceVideoControls) unblockVideoBottomControls(video);
          }, 150);
        });
      }

      if (manualCleanActive || (st.autoCleanEmbeds && isThirdPartyEmbed())) {
        const vr = video.getBoundingClientRect();
        if (vr.width >= 120 && vr.height >= 80) activateCleanPlayer(video);
      }

      if (st.videoEnhanceMode && st.videoEnhanceMode !== 'off') {
        applyVideoEnhance(video, st.videoEnhanceMode);
      } else if (video.dataset.sbEnhance) {
        applyVideoEnhance(video, 'off');
      }

      installKeyboardSeekShortcuts();
      if (st.showVideoTools) {
        attachVideoToolBar(video);
        attachSeekPreview(video);
      }
    }

    if (!st.showVideoTools) removeAllVideoToolBars();
  }

  async function togglePipInFrame() {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        return { ok: true, active: false };
      }
      const target = findActiveVideoInFrame();
      if (!target) return { ok: false, error: 'No video found' };
      target.disablePictureInPicture = false;
      await target.requestPictureInPicture();
      return { ok: true, active: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'PiP requires user click on video' };
    }
  }

  SB.video = {
    enhanceAllVideos,
    cleanAllVideosInFrame,
    removeAllVideoToolBars,
    findActiveVideoInFrame,
    runVideoKeyAction,
    togglePipInFrame,
    collectVideoSources,
    inferSourceLabel,
    applyVideoEnhance,
    ENHANCE_MODES
  };
})();
