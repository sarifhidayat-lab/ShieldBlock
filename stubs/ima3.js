/* ShieldBlock Google IMA3 video ad SDK surrogate (resumes content immediately with 0 ads) */
(() => {
  const noop = () => {};
  const AdEvent = {
    Type: {
      ALL_ADS_COMPLETED: 'allAdsCompleted',
      COMPLETE: 'complete',
      CONTENT_RESUME_REQUESTED: 'contentResumeRequested',
      CONTENT_PAUSE_REQUESTED: 'contentPauseRequested',
      LOADED: 'loaded',
      STARTED: 'started',
      SKIPPED: 'skipped'
    }
  };
  const AdErrorEvent = { Type: { AD_ERROR: 'adError' } };
  const AdsManagerLoadedEvent = { Type: { ADS_MANAGER_LOADED: 'adsManagerLoaded' } };

  class SimpleEmitter {
    constructor() { this._l = new Map(); }
    addEventListener(type, fn) {
      if (!this._l.has(type)) this._l.set(type, new Set());
      this._l.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._l.get(type)?.delete(fn);
    }
    _emit(type, payload) {
      for (const fn of this._l.get(type) || []) {
        try { fn(payload); } catch {}
      }
    }
  }

  class AdsManager extends SimpleEmitter {
    init() {}
    start() {
      setTimeout(() => {
        this._emit(AdEvent.Type.CONTENT_RESUME_REQUESTED, { type: AdEvent.Type.CONTENT_RESUME_REQUESTED });
        this._emit(AdEvent.Type.ALL_ADS_COMPLETED, { type: AdEvent.Type.ALL_ADS_COMPLETED });
      }, 0);
    }
    resize() {}
    destroy() {}
    setVolume() {}
    getVolume() { return 0; }
    getRemainingTime() { return 0; }
    getCuePoints() { return []; }
    collapse() {}
    pause() {}
    resume() {}
    stop() {}
    skip() {}
  }

  class AdsLoader extends SimpleEmitter {
    requestAds() {
      const mgr = new AdsManager();
      setTimeout(() => {
        this._emit(AdsManagerLoadedEvent.Type.ADS_MANAGER_LOADED, {
          getAdsManager: () => mgr
        });
      }, 0);
    }
    contentComplete() {}
    destroy() {}
    getSettings() { return { setVpaidMode: noop, setLocale: noop, setPlayerType: noop, setPlayerVersion: noop, setAutoPlayAdBreaks: noop }; }
  }

  class AdDisplayContainer {
    initialize() {}
    destroy() {}
  }

  class AdsRequest {}
  class AdsRenderingSettings {}

  window.google = window.google || {};
  window.google.ima = {
    VERSION: '3.0.0-stub',
    AdDisplayContainer,
    AdsLoader,
    AdsManager,
    AdsRequest,
    AdsRenderingSettings,
    AdEvent,
    AdErrorEvent,
    AdsManagerLoadedEvent,
    ViewMode: { NORMAL: 'normal', FULLSCREEN: 'fullscreen' },
    ImaSdkSettings: {
      VpaidMode: { DISABLED: 0, ENABLED: 1, INSECURE: 2 }
    },
    settings: {
      setVpaidMode: noop,
      setLocale: noop,
      setPlayerType: noop,
      setPlayerVersion: noop,
      setAutoPlayAdBreaks: noop,
      setDisableCustomPlaybackForIOS10Plus: noop
    }
  };
})();
