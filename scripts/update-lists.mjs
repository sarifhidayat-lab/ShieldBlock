import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUboFilters, validateDnrRule } from '../shared/ubo-parser.js';
import { FALLBACK_POPUP_DOMAINS } from '../shared/defaults.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_DIR = path.resolve(__dirname, '../rules');

// Official upstream uBlock Origin & partner filter lists
// Default-enabled lists stay comfortably under Chrome's 30,000 guaranteed static rule floor.
const UPSTREAM_LISTS = {
  ubo_filters: {
    file: 'ubo-filters.json',
    enabledByDefault: true,
    maxNetworkRules: 5000,
    urls: [
      'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt',
      'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/badware.txt',
      'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/privacy.txt',
      'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/quick-fixes.txt',
      'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/unbreak.txt'
    ]
  },
  easylist_ads: {
    file: 'easylist-ads.json',
    enabledByDefault: true,
    maxNetworkRules: 9500,
    urls: [
      'https://easylist.to/easylist/easylist.txt'
    ]
  },
  easyprivacy: {
    file: 'easyprivacy.json',
    enabledByDefault: true,
    maxNetworkRules: 7500,
    urls: [
      'https://easylist.to/easylist/easyprivacy.txt'
    ]
  },
  malware_urls: {
    file: 'malware-urls.json',
    enabledByDefault: true,
    maxNetworkRules: 3500,
    urls: [
      'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-online.txt'
    ]
  },
  peter_lowe: {
    file: 'peter-lowe.json',
    enabledByDefault: true,
    maxNetworkRules: 4000,
    urls: [
      'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=1&mimetype=plaintext'
    ]
  },
  cookie_notices: {
    file: 'cookie-notices.json',
    enabledByDefault: false,
    maxNetworkRules: 4000,
    urls: [
      'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/annoyances-cookies.txt'
    ]
  },
  social_widgets: {
    file: 'social-widgets.json',
    enabledByDefault: false,
    maxNetworkRules: 4000,
    urls: [
      'https://easylist.to/easylist/fanboy-social.txt'
    ]
  },
  annoyances: {
    file: 'annoyances.json',
    enabledByDefault: false,
    maxNetworkRules: 5000,
    urls: [
      'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/annoyances-others.txt'
    ]
  }
};

const CORE_GENERIC_SELECTORS = [
  '.adsbygoogle',
  'ins.adsbygoogle',
  '[data-ad-slot]',
  '[data-ad-client]',
  '[data-google-query-id]',
  'iframe[src*="doubleclick.net"]',
  'iframe[src*="googlesyndication.com"]',
  'iframe[src*="adnxs.com"]',
  'iframe[src*="taboola.com"]',
  'iframe[src*="outbrain.com"]',
  'iframe[src*="exoclick.com"]',
  'iframe[src*="popads.net"]',
  'iframe[src*="adsterra"]',
  '#taboola-below-article-thumbnails',
  '.trc_rbox_container',
  '.OUTBRAIN',
  '.ad-banner',
  '.ad-container',
  '.ad-wrapper',
  '.sponsored-ad',
  '.advertisement',
  '[id^="google_ads_iframe"]'
];

const FALLBACK_NETWORK_RULES = [
  '||doubleclick.net^',
  '||googlesyndication.com^',
  '||googleadservices.com^',
  '||adnxs.com^',
  '||taboola.com^',
  '||outbrain.com^',
  '||criteo.com^',
  '||popads.net^$popup',
  '||popads.net^',
  '||popcash.net^$popup',
  '||propellerads.com^$popup',
  '||exoclick.com^$popup',
  '||adsterra.com^$popup'
].join('\n');

async function fetchText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'ShieldBlock-ListCompiler/1.0' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function compileLists() {
  fs.mkdirSync(RULES_DIR, { recursive: true });

  const allCosmetic = {
    generic: new Set(CORE_GENERIC_SELECTORS),
    genericRemove: new Set(),
    specific: {},
    specificRemove: {},
    exceptions: {}
  };
  const allPopupDomains = new Set(FALLBACK_POPUP_DOMAINS);
  const meta = {};

  for (const [id, cfg] of Object.entries(UPSTREAM_LISTS)) {
    const outPath = path.join(RULES_DIR, cfg.file);
    let combinedText = '';
    let fetchedAny = false;

    for (const url of cfg.urls) {
      try {
        console.log(`Fetching ${id}: ${url}`);
        const text = await fetchText(url);
        combinedText += '\n' + text;
        fetchedAny = true;
      } catch (err) {
        console.warn(`Warning: failed to fetch ${url}: ${err.message}`);
      }
    }

    if (!fetchedAny) {
      if (fs.existsSync(outPath)) {
        console.warn(`Keeping existing ${cfg.file} (fetch failed).`);
        continue;
      }
      console.warn(`Using fallback rules for ${id}.`);
      combinedText = FALLBACK_NETWORK_RULES;
    }

    const parsed = parseUboFilters(combinedText, {
      startId: 1,
      maxNetworkRules: cfg.maxNetworkRules,
      maxGenericCosmetic: 250,
      maxPopupRules: 800
    });

    const validRules = parsed.networkRules.filter(validateDnrRule);
    if (validRules.length === 0) {
      console.warn(`Skipped writing ${cfg.file}: 0 valid rules parsed.`);
      continue;
    }

    validRules.forEach((rule, idx) => {
      rule.id = idx + 1;
    });

    fs.writeFileSync(outPath, JSON.stringify(validRules));
    meta[id] = {
      networkRules: validRules.length,
      popupRules: parsed.popupRules.length,
      cosmeticRules: parsed.stats.cosmetic,
      enabledByDefault: cfg.enabledByDefault
    };
    console.log(`Wrote ${cfg.file}: ${validRules.length} DNR rules, ${parsed.popupRules.length} popup rules`);

    if (cfg.enabledByDefault) {
      for (const p of parsed.popupRules) {
        if (p.domain) allPopupDomains.add(p.domain);
      }
      for (const s of parsed.cosmetic.generic) {
        if (allCosmetic.generic.size < 280) allCosmetic.generic.add(s);
      }
      for (const s of parsed.cosmetic.genericRemove) {
        if (allCosmetic.genericRemove.size < 120) allCosmetic.genericRemove.add(s);
      }
      if (id === 'ubo_filters') {
        let domainCount = 0;
        for (const [domain, selectors] of Object.entries(parsed.cosmetic.specific)) {
          if (domainCount >= 1800) break;
          if (!allCosmetic.specific[domain]) allCosmetic.specific[domain] = [];
          allCosmetic.specific[domain].push(...selectors.slice(0, 15));
          domainCount++;
        }
        for (const [domain, selectors] of Object.entries(parsed.cosmetic.specificRemove)) {
          if (!allCosmetic.specificRemove[domain]) allCosmetic.specificRemove[domain] = [];
          allCosmetic.specificRemove[domain].push(...selectors.slice(0, 10));
        }
        for (const [domain, selectors] of Object.entries(parsed.cosmetic.exceptions)) {
          if (!allCosmetic.exceptions[domain]) allCosmetic.exceptions[domain] = [];
          allCosmetic.exceptions[domain].push(...selectors.slice(0, 10));
        }
      }
    }
  }

  for (const mapName of ['specific', 'specificRemove', 'exceptions']) {
    for (const k of Object.keys(allCosmetic[mapName])) {
      allCosmetic[mapName][k] = [...new Set(allCosmetic[mapName][k])];
    }
  }

  const cosmeticPayload = {
    generic: [...allCosmetic.generic],
    genericRemove: [...allCosmetic.genericRemove],
    specific: allCosmetic.specific,
    specificRemove: allCosmetic.specificRemove,
    exceptions: allCosmetic.exceptions,
    popupDomains: [...allPopupDomains].slice(0, 1200)
  };

  fs.writeFileSync(
    path.join(RULES_DIR, 'ubo-cosmetic.js'),
    `/* Auto-generated by scripts/update-lists.mjs — pre-compiled uBO cosmetic & popup data */\n` +
    `globalThis.__SB_UBO_COSMETIC__ = ${JSON.stringify(cosmeticPayload)};\n`
  );
  fs.writeFileSync(path.join(RULES_DIR, 'ruleset-meta.json'), JSON.stringify(meta, null, 2));

  const defaultTotal = Object.values(meta)
    .filter((m) => m.enabledByDefault)
    .reduce((sum, m) => sum + m.networkRules, 0);
  const allTotal = Object.values(meta).reduce((sum, m) => sum + m.networkRules, 0);
  console.log(`Default-enabled static DNR rules: ${defaultTotal} (all 8 lists total: ${allTotal})`);
}

compileLists().catch((err) => {
  console.error(err);
  process.exit(1);
});
