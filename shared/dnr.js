import { DEFAULT_SETTINGS, STATIC_RULESET_IDS, normalizeHostname } from './defaults.js';
import { parseUboFilters, validateDnrRule } from './ubo-parser.js';

export const CUSTOM_RULE_ID_START = 1;
export const CUSTOM_RULE_ID_MAX = 19999;
export const ALLOWLIST_RULE_ID_START = 20000;
export const LEARNED_TRACKER_RULE_ID_START = 25000;

/**
 * Builds MV3 dynamic rules from settings (custom uBO filters + imported lists + allowlist).
 * Pure function — easy to unit test outside Chrome.
 */
export function buildDynamicStateFromSettings(settings) {
  const mergedTextParts = [settings.customFiltersText || ''];
  if (Array.isArray(settings.importedLists)) {
    for (const list of settings.importedLists) {
      if (list && list.enabled !== false && typeof list.text === 'string') {
        mergedTextParts.push(list.text);
      }
    }
  }

  const parsed = parseUboFilters(mergedTextParts.join('\n'), {
    startId: CUSTOM_RULE_ID_START,
    maxNetworkRules: CUSTOM_RULE_ID_MAX,
    maxGenericCosmetic: 500,
    maxPopupRules: 1000
  });

  const dynamicRules = [];
  if (settings.enabled !== false) {
    for (const rule of parsed.networkRules) {
      if (validateDnrRule(rule)) dynamicRules.push(rule);
    }

    // Site allowlist -> allowAllRequests (priority 100 overrides all block rules)
    let allowId = ALLOWLIST_RULE_ID_START;
    const allowlisted = Array.isArray(settings.allowlistedDomains) ? settings.allowlistedDomains : [];
    const seenAllow = new Set();
    for (const rawDomain of allowlisted) {
      const domain = normalizeHostname(rawDomain);
      if (!domain || seenAllow.has(domain)) continue;
      seenAllow.add(domain);
      dynamicRules.push({
        id: allowId++,
        priority: 100,
        action: { type: 'allowAllRequests' },
        condition: {
          requestDomains: [domain],
          resourceTypes: ['main_frame', 'sub_frame']
        }
      });
    }

    // Auto-learned cross-site trackers (Privacy Badger 3-site heuristic, third-party sub-resources only)
    if (settings.autoLearnTrackers !== false) {
      let learnedId = LEARNED_TRACKER_RULE_ID_START;
      const trusted = new Set((settings.trustedTrackerDomains || []).map(normalizeHostname).filter(Boolean));
      const learned = Array.isArray(settings.learnedTrackerDomains) ? settings.learnedTrackerDomains : [];
      const seenLearned = new Set();
      for (const rawDomain of learned) {
        if (learnedId > 29999) break;
        const domain = normalizeHostname(rawDomain);
        if (!domain || seenLearned.has(domain) || trusted.has(domain)) continue;
        seenLearned.add(domain);
        dynamicRules.push({
          id: learnedId++,
          priority: 1,
          action: { type: 'block' },
          condition: {
            urlFilter: `||${domain}^`,
            domainType: 'thirdParty',
            resourceTypes: ['script', 'image', 'xmlhttprequest', 'ping', 'sub_frame', 'other']
          }
        });
      }
    }
  }

  return {
    dynamicRules,
    compiledCustomCosmetic: parsed.cosmetic,
    compiledCustomPopups: parsed.popupRules,
    stats: parsed.stats
  };
}

/**
 * Applies static ruleset toggles + dynamic DNR rules + persists compiled custom cosmetic/popup rules.
 * Can be called directly from popup.js, options.js, or service-worker.js without waking the SW.
 */
export async function syncExtensionRules(partialSettings = null) {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const settings = partialSettings ? { ...stored, ...partialSettings } : stored;

  const {
    dynamicRules,
    compiledCustomCosmetic,
    compiledCustomPopups,
    stats
  } = buildDynamicStateFromSettings(settings);

  // 1. Toggle static rulesets directly
  const enableRulesetIds = [];
  const disableRulesetIds = [];
  for (const id of STATIC_RULESET_IDS) {
    if (settings.enabled && Boolean(settings.enabledRulesets?.[id])) {
      enableRulesetIds.push(id);
    } else {
      disableRulesetIds.push(id);
    }
  }

  await chrome.declarativeNetRequest.updateEnabledRulesets({
    enableRulesetIds,
    disableRulesetIds
  });

  // 2. Replace dynamic rules cleanly (prevents ID collisions)
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((r) => r.id);
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds,
    addRules: dynamicRules
  });

  // 3. Persist settings + compiled custom cosmetic/popup rules for fast content-script reads
  await chrome.storage.local.set({
    ...settings,
    compiledCustomCosmetic,
    compiledCustomPopups
  });

  return { stats, dynamicCount: dynamicRules.length };
}
