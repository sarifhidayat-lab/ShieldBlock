(() => {
  if (window.__SB_YT_SKIPPER_INSTALLED__) return;
  window.__SB_YT_SKIPPER_INSTALLED__ = true;

  const STYLE_ID = 'sb-yt-ad-css';
  const YT_AD_CSS = [
    'ytd-ad-slot-renderer,',
    'ytd-promoted-sparkles-web-renderer,',
    'ytd-display-ad-renderer,',
    'ytd-in-feed-ad-layout-renderer,',
    'ytd-banner-promo-renderer,',
    'ytd-companion-slot-renderer,',
    'ytd-action-companion-ad-renderer,',
    '#masthead-ad,',
    '#player-ads,',
    '.ytp-ad-overlay-container,',
    '.ytp-ad-message-container {',
    '  display: none !important;',
    '}'
  ].join('\n');

  const SKIP_SELECTORS = [
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-slot button',
    'button.ytp-ad-skip-button-text',
    'button[id^="skip-button"]',
    '.ytp-skip-ad-button__text'
  ].join(',');

  const AD_OVERLAY_SELECTORS = [
    '.ytp-ad-player-overlay',
    '.ytp-ad-player-overlay-layout',
    '.ytp-ad-preview-container',
    '.ytp-ad-survey-player-overlay',
    '.ytp-ad-module .ytp-ad-text'
  ].join(',');

  let settings = {
    enabled: true,
    autoSkipYoutubeAds: true,
    allowlistedDomains: []
  };

  let observer = null;
  let adPollTimer = null;
  let adActive = false;
  let savedMuted = null;
  let savedRate = 1;
  let lastCountedAt = 0;

  function stopAdPoll() {
    if (adPollTimer) {
      clearInterval(adPollTimer);
      adPollTimer = null;
    }
  }

  function clickSkipButton(btn) {
    if (!btn) return false;
    const st = getComputedStyle(btn);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) < 0.05) return false;
    try {
      btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      btn.click();
      return true;
    } catch {
      return false;
    }
  }

  function isActive() {
    if (!settings.enabled || settings.autoSkipYoutubeAds === false) return false;
    const list = settings.allowlistedDomains || [];
    return !list.some((d) => {
      const clean = String(d || '').toLowerCase();
      return clean === 'youtube.com' || clean.endsWith('.youtube.com');
    });
  }

  function applyStyle(enable) {
    let el = document.getElementById(STYLE_ID);
    if (!enable) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = YT_AD_CSS;
      (document.head || document.documentElement).appendChild(el);
    }
  }

  function countSkippedAd() {
    const now = Date.now();
    if (now - lastCountedAt < 1500) return;
    lastCountedAt = now;
    try {
      window.dispatchEvent(new CustomEvent('shieldblock:video-ad-cleaned', { detail: { count: 1 } }));
    } catch {}
  }

  function handlePlayerAds() {
    if (!isActive()) return;

    // 1. Dismiss enforcement popup if shown
    const enforcement = document.querySelector('ytd-enforcement-message-view-model');
    if (enforcement) {
      const dialog = enforcement.closest('tp-yt-paper-dialog');
      if (dialog) dialog.remove();
      const backdrop = document.querySelector('tp-yt-iron-overlay-backdrop');
      if (backdrop) backdrop.remove();
    }

    const player = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
    if (!player) return;

    const video = player.querySelector('video.html5-main-video') || player.querySelector('video');
    const isAdShowing =
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting') ||
      Boolean(player.querySelector(AD_OVERLAY_SELECTORS));

    if (isAdShowing) {
      if (!adActive && video) {
        adActive = true;
        savedMuted = video.muted;
        savedRate = video.playbackRate > 0 && video.playbackRate <= 4 ? video.playbackRate : 1;
      }

      // Poll every 200ms ONLY while an ad is actively playing so we catch duration load & Skip button unlock
      if (!adPollTimer) {
        adPollTimer = setInterval(handlePlayerAds, 200);
      }

      // Click Skip button immediately if available
      const skipBtn = player.querySelector(SKIP_SELECTORS);
      if (skipBtn && clickSkipButton(skipBtn)) {
        countSkippedAd();
      }

      // Mute & jump to end of ad (or 16x speed if duration not loaded yet)
      if (video) {
        video.muted = true;
        if (Number.isFinite(video.duration) && video.duration > 0 && video.duration < 600) {
          if (video.currentTime < video.duration - 0.15) {
            try { video.currentTime = Math.max(0, video.duration - 0.05); } catch {}
          }
        }
        try { video.playbackRate = 16; } catch {}
        if (video.paused) video.play().catch(() => {});
        countSkippedAd();
      }
    } else if (adActive) {
      // Restore user's normal audio & playback speed immediately after ad ends
      adActive = false;
      stopAdPoll();
      if (video) {
        if (savedMuted !== null) video.muted = savedMuted;
        try { video.playbackRate = savedRate || 1; } catch {}
      }
      savedMuted = null;
      savedRate = 1;
    } else {
      stopAdPoll();
    }
  }

  function start() {
    if (observer) observer.disconnect();
    stopAdPoll();
    if (!isActive()) {
      applyStyle(false);
      return;
    }

    applyStyle(true);
    handlePlayerAds();

    let scheduled = false;
    observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        handlePlayerAds();
      });
    });

    const root = document.body || document.documentElement;
    if (root) {
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class']
      });
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let relevant = false;
    for (const key of ['enabled', 'autoSkipYoutubeAds', 'allowlistedDomains']) {
      if (changes[key]) {
        settings[key] = changes[key].newValue;
        relevant = true;
      }
    }
    if (relevant) start();
  });

  (async () => {
    try {
      const stored = await chrome.storage.local.get(settings);
      settings = { ...settings, ...stored };
      start();
    } catch {}
  })();
})();
