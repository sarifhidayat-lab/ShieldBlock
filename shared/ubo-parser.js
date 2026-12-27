const VALID_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const ASCII_PRINTABLE_RE = /^[\x21-\x7E]+$/;

const RESOURCE_TYPE_MAP = {
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  subdocument: 'sub_frame',
  frame: 'sub_frame',
  document: 'main_frame',
  doc: 'main_frame',
  media: 'media',
  font: 'font',
  ping: 'ping',
  beacon: 'ping',
  websocket: 'websocket',
  object: 'object',
  other: 'other'
};

const SKIP_MODIFIERS = new Set([
  'badfilter',
  'generichide',
  'ghide',
  'elemhide',
  'ehide',
  'specifichide',
  'shide',
  'inline-script',
  'inline-font',
  'cname',
  'webrtc',
  'popunder',
  'empty',
  'mp4'
]);

const SKIP_MODIFIER_PREFIXES = [
  'csp=',
  'redirect=',
  'redirect-rule=',
  'removeparam=',
  'replace=',
  'header=',
  'permissions=',
  'uritransform=',
  'denyallow=',
  'to=',
  'method='
];

const UNSUPPORTED_COSMETIC_TOKENS = [
  ':has-text(',
  ':xpath(',
  ':matches-css(',
  ':matches-attr(',
  ':matches-path(',
  ':style(',
  ':upward(',
  ':watch-attr(',
  ':others(',
  ':min-text-length(',
  ':remove-attr(',
  ':remove-class(',
  '+js('
];

export function isValidDomain(domain) {
  return typeof domain === 'string' && domain.length <= 253 && VALID_DOMAIN_RE.test(domain);
}

function sanitizeDomainList(raw) {
  const included = [];
  const excluded = [];
  for (const part of raw.split('|')) {
    const trimmed = part.trim().toLowerCase();
    if (!trimmed) continue;
    if (trimmed.startsWith('~')) {
      const d = trimmed.slice(1);
      if (isValidDomain(d)) excluded.push(d);
    } else if (isValidDomain(trimmed)) {
      included.push(trimmed);
    }
  }
  return { included, excluded };
}

function extractPopupDomain(urlFilter) {
  // Handle ||example.com^ or ||example.com/path
  const anchorMatch = urlFilter.match(/^\|\|([a-z0-9.-]+)/i);
  if (anchorMatch && isValidDomain(anchorMatch[1].toLowerCase())) {
    return anchorMatch[1].toLowerCase();
  }
  // Handle plain domain
  const cleaned = urlFilter.replace(/^\*?:?\/+/, '').split(/[/?^*]/)[0].toLowerCase();
  return isValidDomain(cleaned) ? cleaned : '';
}

function parseCosmeticLine(line, result) {
  // Skip extended/scriptlet rules (#?#, ##+js, #@?#, ##^)
  if (line.includes('#?#') || line.includes('#@?#') || line.includes('##^') || line.includes('#@#^')) {
    result.stats.skipped++;
    return true;
  }

  let isException = false;
  let sepIdx = line.indexOf('#@#');
  let sepLen = 3;
  if (sepIdx !== -1) {
    isException = true;
  } else {
    sepIdx = line.indexOf('##');
    sepLen = 2;
  }
  if (sepIdx === -1) return false;

  const domainPart = line.slice(0, sepIdx).trim();
  let selector = line.slice(sepIdx + sepLen).trim();
  if (!selector || selector.includes('{') || selector.includes('}')) {
    result.stats.skipped++;
    return true;
  }

  // Check for unsupported uBO procedural pseudo-classes
  for (const token of UNSUPPORTED_COSMETIC_TOKENS) {
    if (selector.includes(token)) {
      result.stats.skipped++;
      return true;
    }
  }

  let forceRemove = false;
  if (selector.endsWith(':remove()')) {
    forceRemove = true;
    selector = selector.slice(0, -':remove()'.length).trim();
    if (!selector) {
      result.stats.skipped++;
      return true;
    }
  }

  if (!domainPart) {
    if (!isException) {
      if (forceRemove) {
        result.cosmetic.genericRemove.push(selector);
      } else {
        result.cosmetic.generic.push(selector);
      }
      result.stats.cosmetic++;
    }
    return true;
  }

  const domains = domainPart.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  let added = false;
  for (const rawDomain of domains) {
    if (rawDomain.startsWith('~')) {
      const neg = rawDomain.slice(1);
      if (isValidDomain(neg)) {
        if (!result.cosmetic.exceptions[neg]) result.cosmetic.exceptions[neg] = [];
        result.cosmetic.exceptions[neg].push(selector);
        added = true;
      }
      continue;
    }
    if (!isValidDomain(rawDomain)) continue;
    if (isException) {
      if (!result.cosmetic.exceptions[rawDomain]) result.cosmetic.exceptions[rawDomain] = [];
      result.cosmetic.exceptions[rawDomain].push(selector);
    } else if (forceRemove) {
      if (!result.cosmetic.specificRemove[rawDomain]) result.cosmetic.specificRemove[rawDomain] = [];
      result.cosmetic.specificRemove[rawDomain].push(selector);
    } else {
      if (!result.cosmetic.specific[rawDomain]) result.cosmetic.specific[rawDomain] = [];
      result.cosmetic.specific[rawDomain].push(selector);
    }
    added = true;
  }

  if (added) result.stats.cosmetic++;
  else result.stats.skipped++;
  return true;
}

/**
 * Parses uBlock Origin / EasyList / Hosts filter text into MV3 DNR rules,
 * popup rules, and cosmetic selector rules.
 */
export function parseUboFilters(text, options = {}) {
  const {
    startId = 1,
    maxNetworkRules = 25000,
    maxGenericCosmetic = 300,
    maxPopupRules = 1000
  } = options;

  const result = {
    networkRules: [],
    popupRules: [],
    cosmetic: {
      generic: [],
      genericRemove: [],
      specific: {},
      specificRemove: {},
      exceptions: {}
    },
    stats: {
      network: 0,
      popup: 0,
      cosmetic: 0,
      skipped: 0
    }
  };

  if (!text || typeof text !== 'string') return result;

  let nextId = startId;
  const seenNetworkKeys = new Set();
  const seenPopupDomains = new Set();

  const lines = text.split(/\r?\n/);
  for (let rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('!') || line.startsWith('[')) continue;
    // Hosts-file comment (# ...) but NOT cosmetic rule (## / #@#)
    if (line.startsWith('#') && !line.startsWith('##') && !line.startsWith('#@#')) continue;

    // 1. Cosmetic rules
    if (line.includes('##') || line.includes('#@#')) {
      parseCosmeticLine(line, result);
      continue;
    }

    // 2. Hosts-file format (e.g., "0.0.0.0 ads.example.com" or "127.0.0.1 tracker.com")
    const hostsMatch = line.match(/^(?:0\.0\.0\.0|127\.0\.0\.1)\s+([a-z0-9.-]+)(?:\s+#.*)?$/i);
    if (hostsMatch) {
      const host = hostsMatch[1].toLowerCase();
      if (host !== 'localhost' && isValidDomain(host) && result.networkRules.length < maxNetworkRules) {
        const urlFilter = `||${host}^`;
        if (!seenNetworkKeys.has(`b:${urlFilter}`)) {
          seenNetworkKeys.add(`b:${urlFilter}`);
          result.networkRules.push({
            id: nextId++,
            priority: 1,
            action: { type: 'block' },
            condition: {
              urlFilter,
              resourceTypes: [
                'script', 'image', 'stylesheet', 'xmlhttprequest',
                'sub_frame', 'media', 'font', 'ping', 'websocket', 'other'
              ]
            }
          });
          result.stats.network++;
        }
      }
      continue;
    }

    // 3. Network rules
    let ruleBody = line;
    let isException = false;
    if (ruleBody.startsWith('@@')) {
      isException = true;
      ruleBody = ruleBody.slice(2);
    }

    // Split $options (ignore if regex rule /.../)
    if (ruleBody.startsWith('/') && (ruleBody.endsWith('/') || /\/\$/.test(ruleBody))) {
      result.stats.skipped++;
      continue;
    }

    let urlFilter = ruleBody;
    let optStr = '';
    const dollarIdx = ruleBody.lastIndexOf('$');
    if (dollarIdx > 0) {
      urlFilter = ruleBody.slice(0, dollarIdx);
      optStr = ruleBody.slice(dollarIdx + 1);
    }

    urlFilter = urlFilter.trim();
    if (!urlFilter || urlFilter.length > 256 || !ASCII_PRINTABLE_RE.test(urlFilter)) {
      result.stats.skipped++;
      continue;
    }
    // Chrome DNR urlFilter cannot start with '||' followed immediately by '*' or empty
    if (urlFilter === '*' || urlFilter === '||' || urlFilter.startsWith('||*')) {
      result.stats.skipped++;
      continue;
    }

    const resourceTypes = [];
    const excludedResourceTypes = [];
    let domainType = null;
    let initiatorDomains = [];
    let excludedInitiatorDomains = [];
    let isPopup = false;
    let isImportant = false;
    let skipRule = false;

    if (optStr) {
      const opts = optStr.split(',').map((o) => o.trim().toLowerCase()).filter(Boolean);
      for (const opt of opts) {
        if (SKIP_MODIFIERS.has(opt) || SKIP_MODIFIER_PREFIXES.some((p) => opt.startsWith(p))) {
          skipRule = true;
          break;
        }
        if (opt === 'popup') {
          isPopup = true;
          continue;
        }
        if (opt === 'important') {
          isImportant = true;
          continue;
        }
        if (opt === 'all') {
          continue;
        }
        if (opt === 'third-party' || opt === '3p') {
          domainType = 'thirdParty';
          continue;
        }
        if (opt === '~third-party' || opt === '1p' || opt === 'first-party') {
          domainType = 'firstParty';
          continue;
        }
        if (opt.startsWith('domain=') || opt.startsWith('from=')) {
          const val = opt.slice(opt.indexOf('=') + 1);
          const { included, excluded } = sanitizeDomainList(val);
          initiatorDomains.push(...included);
          excludedInitiatorDomains.push(...excluded);
          continue;
        }
        if (opt.startsWith('~')) {
          const mapped = RESOURCE_TYPE_MAP[opt.slice(1)];
          if (mapped) excludedResourceTypes.push(mapped);
          continue;
        }
        const mapped = RESOURCE_TYPE_MAP[opt];
        if (mapped) {
          resourceTypes.push(mapped);
        }
      }
    }

    if (skipRule) {
      result.stats.skipped++;
      continue;
    }

    // Record $popup rules for popup-blocker-main.js & service-worker tab guard
    if (isPopup && !isException && result.popupRules.length < maxPopupRules) {
      const domain = extractPopupDomain(urlFilter);
      if (domain && !seenPopupDomains.has(domain)) {
        seenPopupDomains.add(domain);
        result.popupRules.push({
          domain,
          initiatorDomains: initiatorDomains.length ? [...new Set(initiatorDomains)] : undefined
        });
        result.stats.popup++;
      }
      // If rule is ONLY $popup, don't block main_frame network requests
      if (resourceTypes.length === 0) continue;
    }

    if (result.networkRules.length >= maxNetworkRules) continue;

    // Avoid overly broad exception rules that have no domain/path specificity
    if (isException && urlFilter.length < 4) {
      result.stats.skipped++;
      continue;
    }

    const condition = { urlFilter };
    if (!isException) {
      // Never emit main_frame block rules in MV3 DNR (prevents hard ERR_BLOCKED_BY_CLIENT pages)
      const safeResourceTypes = [...new Set(resourceTypes)].filter((t) => t !== 'main_frame');
      if (resourceTypes.length > 0 && safeResourceTypes.length === 0) {
        result.stats.skipped++;
        continue;
      }
      if (safeResourceTypes.length > 0) {
        condition.resourceTypes = safeResourceTypes;
      } else if (excludedResourceTypes.length > 0) {
        condition.excludedResourceTypes = [...new Set([...excludedResourceTypes, 'main_frame'])];
      } else {
        condition.resourceTypes = [
          'script', 'image', 'stylesheet', 'xmlhttprequest',
          'sub_frame', 'media', 'font', 'ping', 'websocket', 'other'
        ];
      }
    } else {
      if (resourceTypes.length > 0) {
        condition.resourceTypes = [...new Set(resourceTypes)];
      } else if (excludedResourceTypes.length > 0) {
        condition.excludedResourceTypes = [...new Set(excludedResourceTypes)];
      }
    }

    if (domainType) condition.domainType = domainType;
    if (initiatorDomains.length > 0) condition.initiatorDomains = [...new Set(initiatorDomains)];
    if (excludedInitiatorDomains.length > 0) {
      condition.excludedInitiatorDomains = [...new Set(excludedInitiatorDomains)];
    }

    const dedupKey = `${isException ? 'a' : 'b'}:${urlFilter}:${condition.domainType || ''}:${(condition.resourceTypes || []).join(',')}:${(condition.initiatorDomains || []).join(',')}`;
    if (seenNetworkKeys.has(dedupKey)) continue;
    seenNetworkKeys.add(dedupKey);

    const priority = isImportant ? 3 : (isException ? 2 : 1);
    result.networkRules.push({
      id: nextId++,
      priority,
      action: { type: isException ? 'allow' : 'block' },
      condition
    });
    result.stats.network++;
  }

  // Deduplicate and cap generic cosmetic selectors for fast style recalc
  result.cosmetic.generic = [...new Set(result.cosmetic.generic)].slice(0, maxGenericCosmetic);
  result.cosmetic.genericRemove = [...new Set(result.cosmetic.genericRemove)].slice(0, maxGenericCosmetic);
  for (const mapName of ['specific', 'specificRemove', 'exceptions']) {
    const map = result.cosmetic[mapName];
    for (const key of Object.keys(map)) {
      map[key] = [...new Set(map[key])];
    }
  }

  return result;
}

/**
 * Validates that a DNR rule conforms to Chrome MV3 declarativeNetRequest requirements.
 */
export function validateDnrRule(rule) {
  if (!rule || typeof rule !== 'object') return false;
  if (!Number.isInteger(rule.id) || rule.id <= 0) return false;
  if (!rule.action || !['block', 'allow', 'allowAllRequests', 'redirect', 'modifyHeaders'].includes(rule.action.type)) return false;
  if (rule.action.type === 'redirect' && !rule.action.redirect?.extensionPath && !rule.action.redirect?.transform) return false;
  if (rule.action.type === 'modifyHeaders' && !Array.isArray(rule.action.requestHeaders) && !Array.isArray(rule.action.responseHeaders)) return false;
  if (!rule.condition || typeof rule.condition !== 'object') return false;
  if (rule.condition.urlFilter !== undefined) {
    if (typeof rule.condition.urlFilter !== 'string' || !rule.condition.urlFilter.length) return false;
    if (!ASCII_PRINTABLE_RE.test(rule.condition.urlFilter)) return false;
  }
  for (const field of ['initiatorDomains', 'excludedInitiatorDomains', 'requestDomains']) {
    if (rule.condition[field] !== undefined) {
      if (!Array.isArray(rule.condition[field]) || rule.condition[field].length === 0) return false;
      if (!rule.condition[field].every(isValidDomain)) return false;
    }
  }
  return true;
}
