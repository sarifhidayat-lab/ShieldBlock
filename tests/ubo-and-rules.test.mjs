import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { parseUboFilters, validateDnrRule } from '../shared/ubo-parser.js';
import { buildDynamicStateFromSettings, ALLOWLIST_RULE_ID_START } from '../shared/dnr.js';
import { DEFAULT_SETTINGS, normalizeHostname, isDomainMatch } from '../shared/defaults.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  // PNG signature + IHDR chunk starts at byte 16 (width: 4 bytes BE, height: 4 bytes BE)
  assert.equal(buf[0], 137);
  assert.equal(buf.toString('ascii', 1, 4), 'PNG');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

test('manifest.json is valid MV3 and all referenced files & icons exist with exact dimensions', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.action, 'manifest.action must exist');
  assert.ok(manifest.permissions.includes('tabs'), 'tabs permission required for tab.url');
  assert.ok(manifest.permissions.includes('declarativeNetRequest'));

  // Check icons exist and match exact pixel dimensions
  for (const [sizeStr, relPath] of Object.entries(manifest.icons)) {
    const abs = path.join(ROOT, relPath);
    assert.ok(fs.existsSync(abs), `Missing icon: ${relPath}`);
    const dims = readPngDimensions(abs);
    const size = Number(sizeStr);
    assert.equal(dims.width, size, `${relPath} width mismatch`);
    assert.equal(dims.height, size, `${relPath} height mismatch`);
  }

  // Check SW, popup, options, content scripts, and DNR rulesets exist
  assert.ok(fs.existsSync(path.join(ROOT, manifest.background.service_worker)));
  assert.ok(fs.existsSync(path.join(ROOT, manifest.action.default_popup)));
  assert.ok(fs.existsSync(path.join(ROOT, manifest.options_page)));

  for (const cs of manifest.content_scripts) {
    for (const jsFile of cs.js || []) {
      assert.ok(fs.existsSync(path.join(ROOT, jsFile)), `Missing content script: ${jsFile}`);
    }
  }

  for (const rs of manifest.declarative_net_request.rule_resources) {
    assert.ok(fs.existsSync(path.join(ROOT, rs.path)), `Missing ruleset: ${rs.path}`);
  }
});

test('popup.html, options.html, and offscreen/hls-worker.html contain no inline scripts or inline event handlers', () => {
  for (const rel of ['popup/popup.html', 'options/options.html', 'offscreen/hls-worker.html']) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    // Every <script> tag must have a src= attribute
    const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
    for (const tag of scriptTags) {
      assert.match(tag, /\bsrc=/i, `Inline script found in ${rel}: ${tag}`);
    }
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `Inline event handler found in ${rel}`);
  }
});

test('compiled static DNR rulesets are valid MV3 rules and default-enabled rules stay within 30k floor', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  let enabledTotal = 0;

  for (const rs of manifest.declarative_net_request.rule_resources) {
    const rules = JSON.parse(fs.readFileSync(path.join(ROOT, rs.path), 'utf8'));
    assert.ok(Array.isArray(rules) && rules.length > 0, `${rs.path} must contain rules`);
    const ids = new Set();
    for (const rule of rules) {
      assert.ok(validateDnrRule(rule), `Invalid DNR rule in ${rs.path}: ${JSON.stringify(rule)}`);
      assert.ok(!ids.has(rule.id), `Duplicate rule ID ${rule.id} in ${rs.path}`);
      if (rule.action.type === 'block') {
        const blocksMainFrame =
          (Array.isArray(rule.condition.resourceTypes) && rule.condition.resourceTypes.includes('main_frame')) ||
          (!rule.condition.resourceTypes && !(rule.condition.excludedResourceTypes || []).includes('main_frame'));
        assert.equal(blocksMainFrame, false, `Rule ${rule.id} in ${rs.path} must not block main_frame`);
      }
      if (rule.action.type === 'redirect' && rule.action.redirect?.extensionPath) {
        const stubPath = path.join(ROOT, rule.action.redirect.extensionPath.replace(/^\/+/, ''));
        assert.ok(fs.existsSync(stubPath), `Missing redirect stub file: ${rule.action.redirect.extensionPath}`);
      }
      ids.add(rule.id);
    }
    if (rs.enabled) enabledTotal += rules.length;
  }

  assert.ok(enabledTotal <= 30000, `Default-enabled static rules (${enabledTotal}) exceeds Chrome 30,000 guaranteed floor`);
});

test('rules/ubo-cosmetic.js loads cleanly and populates __SB_UBO_COSMETIC__', () => {
  const code = fs.readFileSync(path.join(ROOT, 'rules/ubo-cosmetic.js'), 'utf8');
  const sandbox = { globalThis: {} };
  vm.runInNewContext(code, sandbox);
  const data = sandbox.globalThis.__SB_UBO_COSMETIC__;
  assert.ok(data, '__SB_UBO_COSMETIC__ missing');
  assert.ok(Array.isArray(data.generic) && data.generic.length >= 20);
  assert.ok(Array.isArray(data.popupDomains) && data.popupDomains.length >= 15);
  assert.equal(typeof data.specific, 'object');
});

test('parseUboFilters handles network, exception, hosts, $popup, and cosmetic uBO syntax', () => {
  const sample = `
    ! Comment line
    [Adblock Plus 2.0]
    ||ads.example.com^$script,3p,domain=news.com|~safe.org
    @@||cdn.trusted.com^$image
    0.0.0.0 tracker.badsite.net
    ||popunder.biz^$popup,domain=stream.tv
    ##.global-ad
    example.com##.promo-banner
    example.com##.sticky-ad:remove()
    example.com#@#.global-ad
    example.com##div:has-text(Sponsored)
    ||bad.com^$generichide
  `;

  const parsed = parseUboFilters(sample);

  // Network rules: ads.example.com, cdn.trusted.com, tracker.badsite.net
  assert.equal(parsed.networkRules.length, 3);
  assert.equal(parsed.networkRules[0].action.type, 'block');
  assert.equal(parsed.networkRules[0].condition.domainType, 'thirdParty');
  assert.deepEqual(parsed.networkRules[0].condition.resourceTypes, ['script']);
  assert.deepEqual(parsed.networkRules[0].condition.initiatorDomains, ['news.com']);
  assert.deepEqual(parsed.networkRules[0].condition.excludedInitiatorDomains, ['safe.org']);

  assert.equal(parsed.networkRules[1].action.type, 'allow');
  assert.equal(parsed.networkRules[1].priority, 2);

  assert.equal(parsed.networkRules[2].condition.urlFilter, '||tracker.badsite.net^');

  // Popup rule
  assert.equal(parsed.popupRules.length, 1);
  assert.equal(parsed.popupRules[0].domain, 'popunder.biz');
  assert.deepEqual(parsed.popupRules[0].initiatorDomains, ['stream.tv']);

  // Cosmetic rules
  assert.deepEqual(parsed.cosmetic.generic, ['.global-ad']);
  assert.deepEqual(parsed.cosmetic.specific['example.com'], ['.promo-banner']);
  assert.deepEqual(parsed.cosmetic.specificRemove['example.com'], ['.sticky-ad']);
  assert.deepEqual(parsed.cosmetic.exceptions['example.com'], ['.global-ad']);

  // Unsupported :has-text and $generichide skipped cleanly
  assert.equal(parsed.stats.skipped, 2);
});

test('buildDynamicStateFromSettings partitions IDs cleanly without collisions', () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    customFiltersText: '||ads.test.com^\n||pop.test.com^$popup\ntest.com##.banner',
    allowlistedDomains: ['https://www.trusted.org/page', 'friendly.io']
  };

  const state = buildDynamicStateFromSettings(settings);
  const ids = state.dynamicRules.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'Dynamic rule IDs must be unique');

  const allowRules = state.dynamicRules.filter((r) => r.action.type === 'allowAllRequests');
  assert.equal(allowRules.length, 2);
  assert.ok(allowRules.every((r) => r.id >= ALLOWLIST_RULE_ID_START && r.priority === 100));
  assert.deepEqual(state.compiledCustomCosmetic.specific['test.com'], ['.banner']);
  assert.equal(state.compiledCustomPopups[0].domain, 'pop.test.com');
});

test('hostname normalization and domain matching work accurately', () => {
  assert.equal(normalizeHostname('https://www.Sub.Example.COM/path?x=1'), 'sub.example.com');
  assert.equal(normalizeHostname('chrome://extensions'), '');
  assert.equal(isDomainMatch('sub.example.com', 'example.com'), true);
  assert.equal(isDomainMatch('notexample.com', 'example.com'), false);
});

test('perf optimizer and video enhancement defaults and manifest wiring are configured', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const perfEntry = manifest.content_scripts.find((c) => (c.js || []).includes('content/perf-optimizer.js'));
  assert.ok(perfEntry, 'content/perf-optimizer.js must be registered in manifest.json');
  assert.equal(perfEntry.run_at, 'document_end');
  assert.ok(manifest.permissions.includes('downloads'), 'downloads permission required for video download');
  assert.ok(manifest.permissions.includes('offscreen'), 'offscreen permission required for background HLS worker');
  assert.ok(manifest.permissions.includes('nativeMessaging'), 'nativeMessaging permission required for the Rust native host');
  assert.ok(manifest.permissions.includes('cookies'), 'cookies permission required for age-gate login');
  assert.ok(fs.existsSync(path.join(ROOT, 'offscreen/hls-worker.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'native-host/com.shieldblock.ytdlp.json')));
  assert.equal(DEFAULT_SETTINGS.lazyLoadMedia, true);
  assert.equal(DEFAULT_SETTINGS.viewportRenderMode, 'css');
  assert.equal(DEFAULT_SETTINGS.forceVideoControls, true);
  assert.equal(DEFAULT_SETTINGS.defaultMuteVideo, true);
  assert.equal(DEFAULT_SETTINGS.showVideoTools, true);
  assert.equal(DEFAULT_SETTINGS.videoEnhanceMode, 'off');
  assert.equal(DEFAULT_SETTINGS.autoCleanEmbeds, false);
  assert.equal(DEFAULT_SETTINGS.preferredHlsQuality, 'best');
  assert.equal(DEFAULT_SETTINGS.hlsStartTime, '');
  assert.equal(DEFAULT_SETTINGS.hlsEndTime, '');
  assert.equal(DEFAULT_SETTINGS.autoSkipYoutubeAds, true);
  assert.equal(DEFAULT_SETTINGS.autoLearnTrackers, true);
  assert.equal(DEFAULT_SETTINGS.autoRejectCookies, true);
  const learnedState = buildDynamicStateFromSettings({
    ...DEFAULT_SETTINGS,
    learnedTrackerDomains: ['sneaky-tracker.xyz', 'trusted-cdn.xyz'],
    trustedTrackerDomains: ['trusted-cdn.xyz']
  });
  const learnedRules = learnedState.dynamicRules.filter((r) => r.id >= 25000);
  assert.equal(learnedRules.length, 1);
  assert.equal(learnedRules[0].condition.urlFilter, '||sneaky-tracker.xyz^');
  assert.equal(learnedRules[0].condition.domainType, 'thirdParty');
});

test('vendor/mux.min.js loads cleanly and exposes muxjs.mp4.Transmuxer', () => {
  const muxPath = path.join(ROOT, 'vendor/mux.min.js');
  assert.ok(fs.existsSync(muxPath), 'vendor/mux.min.js must exist');
  const code = fs.readFileSync(muxPath, 'utf8');
  const sandbox = { window: {}, self: {}, globalThis: {} };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  assert.equal(typeof sandbox.muxjs?.mp4?.Transmuxer, 'function');
});

test('video-enhancer source selector extracts labels and multi-source <source> entries cleanly', () => {
  const code = fs.readFileSync(path.join(ROOT, 'content/video-enhancer.js'), 'utf8');
  const sandbox = {
    URL,
    location: { href: 'https://example.com/watch', hostname: 'example.com' },
    document: { body: null, documentElement: {} },
    window: {},
    chrome: { storage: { local: { set: async () => {} } }, runtime: { sendMessage: async () => ({}) } },
    globalThis: {
      __SB__: {
        HOSTNAME: 'example.com',
        SAFE_PLAYER_DOMAINS: [],
        LEGIT_PLAYER_CLASS_RE: /$/,
        settings: {},
        isActive: () => true,
        isDomainMatch: () => false,
        hls: { detectedMedia: { direct: [], hls: [], blobFiles: new Set() } }
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox;
  vm.runInNewContext(code, sandbox);

  const { inferSourceLabel, collectVideoSources, ENHANCE_MODES } = sandbox.globalThis.__SB__.video;
  assert.ok(ENHANCE_MODES.sharp.filter.includes('sb-enhance-sharp'));
  assert.ok(ENHANCE_MODES.vivid.filter.includes('saturate('));
  assert.equal(ENHANCE_MODES.off.filter, '');
  assert.equal(inferSourceLabel('1080', 'https://cdn.test/v.mp4', 'video/mp4', 0), '1080p');
  assert.equal(inferSourceLabel('', 'https://cdn.test/clip_720p.webm', 'video/webm', 0), '720p WEBM');
  assert.equal(inferSourceLabel('', 'https://cdn.test/video.mp4', 'video/mp4', 1), 'MP4 #2');

  const mkSource = (src, attrs) => ({
    src,
    getAttribute: (k) => attrs[k] || ''
  });
  const mockVideo = {
    currentSrc: 'https://cdn.test/v-720p.mp4',
    parentElement: null,
    getAttribute: () => '',
    canPlayType: () => 'probably',
    querySelectorAll: () => [
      mkSource('https://cdn.test/v-1080p.mp4', { type: 'video/mp4', label: '1080p' }),
      mkSource('https://cdn.test/v-720p.mp4', { type: 'video/mp4', label: '720p' }),
      mkSource('https://cdn.test/master.m3u8', { type: 'application/x-mpegurl', label: 'HLS' })
    ]
  };
  const collected = collectVideoSources(mockVideo);
  assert.equal(collected.length, 2, 'Should include the 2 directly playable sources and skip HLS');
  assert.equal(collected[0].label, '1080p');
  assert.equal(collected[0].active, false);
  assert.equal(collected[1].label, '720p');
  assert.equal(collected[1].active, true);
});

test('privacy-params.json has valid site-specific param stripping and hyperlink ping blocking', () => {
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'rules/privacy-params.json'), 'utf8'));
  assert.ok(Array.isArray(rules) && rules.length >= 10, 'Expected global + ping + site-specific rules');
  const ids = rules.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'privacy-params rule IDs must be unique');
  const pingRule = rules.find((r) => r.action?.type === 'block' && (r.condition?.resourceTypes || []).includes('ping'));
  assert.ok(pingRule, 'Must include native <a ping> block rule');
  const ytRule = rules.find((r) => (r.condition?.requestDomains || []).includes('youtube.com'));
  assert.ok(ytRule && ytRule.action?.redirect?.transform?.queryTransform?.removeParams.includes('si'));
  for (const r of rules) {
    if (r.action?.type === 'block') {
      assert.ok(!(r.condition?.resourceTypes || []).includes('main_frame'), 'Never block main_frame');
    }
  }
});
