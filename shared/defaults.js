export const STATIC_RULESET_IDS = [
  'surrogates',
  'privacy_params',
  'ubo_filters',
  'easylist_ads',
  'easyprivacy',
  'malware_urls',
  'peter_lowe',
  'cookie_notices',
  'social_widgets',
  'annoyances'
];

export const DEFAULT_SETTINGS = {
  enabled: true,
  enableCosmeticFilters: true,
  ignoreGenericCosmetic: false,
  autoLearnTrackers: true,
  autoRejectCookies: true,
  enabledRulesets: {
    surrogates: true,
    privacy_params: true,
    ubo_filters: true,
    easylist_ads: true,
    easyprivacy: true,
    malware_urls: true,
    peter_lowe: true,
    cookie_notices: false,
    social_widgets: false,
    annoyances: false
  },
  popupBlockMode: 'balanced', // 'off' | 'balanced' | 'strict'
  videoClickGuard: true,
  autoSkipYoutubeAds: true,
  forceVideoControls: true,
  defaultMuteVideo: true,
  showVideoTools: true,
  videoEnhanceMode: 'off', // 'off' | 'sharp' | 'vivid' | 'bright'
  autoCleanEmbeds: false,
  preferredHlsQuality: 'best', // 'best' | '1080' | '720' | '480' | '360' | 'audio-m4a'
  hlsStartTime: '', // e.g. '1:30' or '90' (empty = start)
  hlsEndTime: '',   // e.g. '4:00' or '240' (empty = full)
  selectorRemoveMode: 'remove', // 'hide' | 'remove'
  showPopupToast: true,
  lazyLoadMedia: true,
  viewportRenderMode: 'css', // 'off' | 'css' | 'dom'
  allowlistedDomains: [],
  customFiltersText: [
    '! ShieldBlock — Custom uBlock Origin Filters',
    '! Network rule example: ||ads.example.com^',
    '! Popup rule example: ||popunder.example.com^$popup',
    '! Cosmetic selector example: example.com##.promo-banner',
    '! Exception example: example.com#@#.ad-banner'
  ].join('\n'),
  importedLists: [], // [{ name, url, updatedAt, text, counts }]
  compiledCustomCosmetic: {
    generic: [],
    genericRemove: [],
    specific: {},
    specificRemove: {},
    exceptions: {}
  },
  compiledCustomPopups: [],
  downloadItems: [],
  trackerSightings: {},
  learnedTrackerDomains: [],
  trustedTrackerDomains: []
};

export const SAFE_THIRD_PARTY_DOMAINS = [
  'googleapis.com', 'gstatic.com', 'google.com', 'googleusercontent.com',
  'cloudflare.com', 'cloudflareinsights.com', 'jsdelivr.net', 'unpkg.com',
  'github.com', 'githubusercontent.com', 'gitlab.com',
  'youtube.com', 'ytimg.com', 'googlevideo.com', 'vimeo.com', 'vimeocdn.com',
  'twimg.com', 'fbcdn.net', 'cdninstagram.com', 'tiktokcdn.com',
  'akamaihd.net', 'akamaized.net', 'fastly.net', 'cloudfront.net', 'amazonaws.com',
  'stripe.com', 'paypal.com', 'braintreegateway.com',
  'hcaptcha.com', 'recaptcha.net', 'gravatar.com', 'wp.com', 'jquery.com',
  'bootstrapcdn.com', 'fontawesome.com', 'typekit.net', 'vimeo.com'
];

export const FALLBACK_POPUP_DOMAINS = [
  'popads.net',
  'popcash.net',
  'propellerads.com',
  'exoclick.com',
  'adsterra.com',
  'juicyads.com',
  'trafficjunky.net',
  'clickadu.com',
  'hilltopads.net',
  'adcash.com',
  'onclkds.com',
  'doubleclick.net',
  'googlesyndication.com',
  'revcontent.com',
  'mgid.com',
  'outbrain.com',
  'taboola.com'
];

export function normalizeHostname(input) {
  if (!input || typeof input !== 'string') return '';
  let host = input.trim().toLowerCase();
  if (host.includes('://')) {
    try {
      const parsed = new URL(host);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      host = parsed.hostname.toLowerCase();
    } catch {
      return '';
    }
  }
  host = host.replace(/^www\./, '').replace(/\.+$/, '');
  return /^[a-z0-9.-]+$/.test(host) ? host : '';
}

export function isDomainMatch(hostname, ruleDomain) {
  if (!hostname || !ruleDomain) return false;
  const h = hostname.toLowerCase();
  const d = ruleDomain.toLowerCase();
  return h === d || h.endsWith('.' + d);
}
