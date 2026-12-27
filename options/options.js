import { DEFAULT_SETTINGS, normalizeHostname } from '../shared/defaults.js';
import { syncExtensionRules } from '../shared/dnr.js';
import { parseUboFilters } from '../shared/ubo-parser.js';

const saveStatusEl = document.getElementById('save-status');
const customFiltersEl = document.getElementById('custom-filters');
const parseSummaryEl = document.getElementById('parse-summary');
const saveFiltersBtn = document.getElementById('save-filters-btn');
const listUrlInput = document.getElementById('list-url-input');
const fetchListBtn = document.getElementById('fetch-list-btn');
const listFileInput = document.getElementById('list-file-input');
const importedListsEl = document.getElementById('imported-lists');
const optPopupMode = document.getElementById('opt-popup-mode');
const optRemoveMode = document.getElementById('opt-remove-mode');
const optCosmeticEnabled = document.getElementById('opt-cosmetic-enabled');
const optIgnoreGeneric = document.getElementById('opt-ignore-generic');
const optHlsQuality = document.getElementById('opt-hls-quality');
const optViewportRender = document.getElementById('opt-viewport-render');
const optLazyMedia = document.getElementById('opt-lazy-media');
const optYtSkip = document.getElementById('opt-yt-skip');
const optVideoGuard = document.getElementById('opt-video-guard');
const optForceControls = document.getElementById('opt-force-controls');
const optDefaultMute = document.getElementById('opt-default-mute');
const optAutoCleanEmbeds = document.getElementById('opt-auto-clean-embeds');
const optVideoTools = document.getElementById('opt-video-tools');
const optToast = document.getElementById('opt-toast');
const optLearnTrackers = document.getElementById('opt-learn-trackers');
const optRejectCookies = document.getElementById('opt-reject-cookies');
const allowlistInput = document.getElementById('allowlist-input');
const addAllowlistBtn = document.getElementById('add-allowlist-btn');
const allowlistItemsEl = document.getElementById('allowlist-items');
const learnedTrackersListEl = document.getElementById('learned-trackers-list');
const clearLearnedBtn = document.getElementById('clear-learned-btn');
const exportBtn = document.getElementById('export-btn');
const importJsonBtn = document.getElementById('import-json-btn');
const importJsonFile = document.getElementById('import-json-file');

// --- Page Tabs & YouTube Native Host Setup ---
const tabSettingsBtn = document.getElementById('tab-settings');
const tabYtSetupBtn = document.getElementById('tab-yt-setup');
const panelSettings = document.getElementById('panel-settings');
const panelYtSetup = document.getElementById('panel-yt-setup');
const ytHostPill = document.getElementById('yt-host-pill');
const ytHostDetail = document.getElementById('yt-host-detail');
const ytPingBtn = document.getElementById('yt-ping-btn');
const ytExtIdInput = document.getElementById('yt-ext-id');
const ytCopyIdBtn = document.getElementById('yt-copy-id-btn');
const ytPrereqHint = document.getElementById('yt-prereq-hint');
const ytBuildCmdEl = document.getElementById('yt-build-cmd');
const ytRegCmdEl = document.getElementById('yt-reg-cmd');
const ytManifestJsonEl = document.getElementById('yt-manifest-json');
const ytCopyBuildBtn = document.getElementById('yt-copy-build-btn');
const ytCopyRegBtn = document.getElementById('yt-copy-reg-btn');
const ytCopyManifestBtn = document.getElementById('yt-copy-manifest-btn');
const osTabBtns = [...document.querySelectorAll('.os-tab')];

let settings = { ...DEFAULT_SETTINGS };
let statusTimer = null;

function flashStatus(text = 'Saved') {
  saveStatusEl.textContent = text;
  saveStatusEl.hidden = false;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    saveStatusEl.hidden = true;
  }, 2200);
}

function updateParseSummary() {
  const parsed = parseUboFilters(customFiltersEl.value);
  const s = parsed.stats;
  parseSummaryEl.textContent = `Parsed: ${s.network} network • ${s.popup} popup • ${s.cosmetic} cosmetic (${s.skipped} skipped)`;
}

function renderImportedLists() {
  importedListsEl.innerHTML = '';
  for (let i = 0; i < (settings.importedLists || []).length; i++) {
    const item = settings.importedLists[i];
    const li = document.createElement('li');
    const info = document.createElement('span');
    info.textContent = `${item.name} (${item.counts?.network || 0} net, ${item.counts?.cosmetic || 0} css, ${item.counts?.popup || 0} pop)`;

    const del = document.createElement('button');
    del.className = 'del-btn';
    del.type = 'button';
    del.textContent = '×';
    del.addEventListener('click', async () => {
      settings.importedLists.splice(i, 1);
      await syncExtensionRules({ importedLists: settings.importedLists });
      renderImportedLists();
      flashStatus('List removed');
    });

    li.append(info, del);
    importedListsEl.appendChild(li);
  }
}

function renderAllowlist() {
  allowlistItemsEl.innerHTML = '';
  for (const domain of settings.allowlistedDomains || []) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = domain;

    const del = document.createElement('button');
    del.className = 'del-btn';
    del.type = 'button';
    del.textContent = '×';
    del.addEventListener('click', async () => {
      settings.allowlistedDomains = settings.allowlistedDomains.filter((d) => d !== domain);
      await syncExtensionRules({ allowlistedDomains: settings.allowlistedDomains });
      renderAllowlist();
      flashStatus('Allowlist updated');
    });

    li.append(span, del);
    allowlistItemsEl.appendChild(li);
  }
}

function renderLearnedTrackers() {
  learnedTrackersListEl.innerHTML = '';
  const list = settings.learnedTrackerDomains || [];
  if (!list.length) {
    const li = document.createElement('li');
    li.style.color = '#64748b';
    li.textContent = 'None learned yet (auto-blocks after 3+ sites).';
    learnedTrackersListEl.appendChild(li);
    return;
  }
  for (const domain of list) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = domain;

    const del = document.createElement('button');
    del.className = 'del-btn';
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Trust this domain (unblock)';
    del.addEventListener('click', async () => {
      settings.learnedTrackerDomains = settings.learnedTrackerDomains.filter((d) => d !== domain);
      const trusted = [...new Set([...(settings.trustedTrackerDomains || []), domain])];
      settings.trustedTrackerDomains = trusted;
      await syncExtensionRules({
        learnedTrackerDomains: settings.learnedTrackerDomains,
        trustedTrackerDomains: trusted
      });
      renderLearnedTrackers();
      flashStatus(`Trusted ${domain}`);
    });

    li.append(span, del);
    learnedTrackersListEl.appendChild(li);
  }
}

async function init() {
  settings = await chrome.storage.local.get(DEFAULT_SETTINGS);

  document.querySelectorAll('input[data-ruleset]').forEach((cb) => {
    const id = cb.dataset.ruleset;
    cb.checked = Boolean(settings.enabledRulesets?.[id]);
    cb.addEventListener('change', async () => {
      settings.enabledRulesets = { ...settings.enabledRulesets, [id]: cb.checked };
      await syncExtensionRules({ enabledRulesets: settings.enabledRulesets });
      flashStatus('Filter lists updated');
    });
  });

  // Load compiled rule counts for each built-in list
  try {
    const metaRes = await fetch(chrome.runtime.getURL('rules/ruleset-meta.json'));
    if (metaRes.ok) {
      const meta = await metaRes.json();
      document.querySelectorAll('[data-meta]').forEach((el) => {
        const info = meta[el.dataset.meta];
        if (info) {
          el.textContent = `(${info.networkRules.toLocaleString()} rules)`;
        }
      });
    }
  } catch {}

  optCosmeticEnabled.checked = settings.enableCosmeticFilters !== false;
  optIgnoreGeneric.checked = Boolean(settings.ignoreGenericCosmetic);

  customFiltersEl.value = settings.customFiltersText || '';
  updateParseSummary();

  optPopupMode.value = settings.popupBlockMode || 'balanced';
  optRemoveMode.value = settings.selectorRemoveMode || 'remove';
  optHlsQuality.value = settings.preferredHlsQuality || 'best';
  optViewportRender.value = settings.viewportRenderMode || 'css';
  optLazyMedia.checked = settings.lazyLoadMedia !== false;
  optYtSkip.checked = settings.autoSkipYoutubeAds !== false;
  optVideoGuard.checked = settings.videoClickGuard !== false;
  optForceControls.checked = settings.forceVideoControls !== false;
  optDefaultMute.checked = settings.defaultMuteVideo !== false;
  optAutoCleanEmbeds.checked = settings.autoCleanEmbeds !== false;
  optVideoTools.checked = settings.showVideoTools !== false;
  optToast.checked = settings.showPopupToast !== false;
  optLearnTrackers.checked = settings.autoLearnTrackers !== false;
  optRejectCookies.checked = settings.autoRejectCookies !== false;

  renderImportedLists();
  renderAllowlist();
  renderLearnedTrackers();
}

customFiltersEl.addEventListener('input', updateParseSummary);

saveFiltersBtn.addEventListener('click', async () => {
  settings.customFiltersText = customFiltersEl.value;
  const { dynamicCount } = await syncExtensionRules({ customFiltersText: settings.customFiltersText });
  updateParseSummary();
  flashStatus(`Applied (${dynamicCount} dynamic DNR rules)`);
});

async function addImportedList(name, text, url = '') {
  const parsed = parseUboFilters(text, { maxNetworkRules: 10000 });
  const total = parsed.stats.network + parsed.stats.popup + parsed.stats.cosmetic;
  if (total === 0) {
    flashStatus('No valid uBO rules found');
    return;
  }
  const lists = [...(settings.importedLists || [])];
  lists.push({
    name,
    url,
    enabled: true,
    updatedAt: Date.now(),
    text,
    counts: parsed.stats
  });
  settings.importedLists = lists;
  await syncExtensionRules({ importedLists: lists });
  renderImportedLists();
  flashStatus(`Imported ${total} rules`);
}

fetchListBtn.addEventListener('click', async () => {
  const url = listUrlInput.value.trim();
  if (!url) return;
  fetchListBtn.disabled = true;
  fetchListBtn.textContent = 'Fetching...';
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const name = new URL(url).pathname.split('/').pop() || url;
    await addImportedList(name, text, url);
    listUrlInput.value = '';
  } catch (err) {
    flashStatus(`Fetch failed: ${err.message}`);
  } finally {
    fetchListBtn.disabled = false;
    fetchListBtn.textContent = 'Fetch & Add';
  }
});

listFileInput.addEventListener('change', async () => {
  const file = listFileInput.files?.[0];
  if (!file) return;
  const text = await file.text();
  await addImportedList(file.name, text);
  listFileInput.value = '';
});

optCosmeticEnabled.addEventListener('change', async () => {
  settings.enableCosmeticFilters = optCosmeticEnabled.checked;
  await chrome.storage.local.set({ enableCosmeticFilters: settings.enableCosmeticFilters });
  flashStatus();
});

optIgnoreGeneric.addEventListener('change', async () => {
  settings.ignoreGenericCosmetic = optIgnoreGeneric.checked;
  await chrome.storage.local.set({ ignoreGenericCosmetic: settings.ignoreGenericCosmetic });
  flashStatus();
});

optPopupMode.addEventListener('change', async () => {
  settings.popupBlockMode = optPopupMode.value;
  await chrome.storage.local.set({ popupBlockMode: settings.popupBlockMode });
  flashStatus();
});

optRemoveMode.addEventListener('change', async () => {
  settings.selectorRemoveMode = optRemoveMode.value;
  await chrome.storage.local.set({ selectorRemoveMode: settings.selectorRemoveMode });
  flashStatus();
});

optHlsQuality.addEventListener('change', async () => {
  settings.preferredHlsQuality = optHlsQuality.value;
  await chrome.storage.local.set({ preferredHlsQuality: settings.preferredHlsQuality });
  flashStatus();
});

optViewportRender.addEventListener('change', async () => {
  settings.viewportRenderMode = optViewportRender.value;
  await chrome.storage.local.set({ viewportRenderMode: settings.viewportRenderMode });
  flashStatus();
});

optLazyMedia.addEventListener('change', async () => {
  settings.lazyLoadMedia = optLazyMedia.checked;
  await chrome.storage.local.set({ lazyLoadMedia: settings.lazyLoadMedia });
  flashStatus();
});

optYtSkip.addEventListener('change', async () => {
  settings.autoSkipYoutubeAds = optYtSkip.checked;
  await chrome.storage.local.set({ autoSkipYoutubeAds: settings.autoSkipYoutubeAds });
  flashStatus();
});

optVideoGuard.addEventListener('change', async () => {
  settings.videoClickGuard = optVideoGuard.checked;
  await chrome.storage.local.set({ videoClickGuard: settings.videoClickGuard });
  flashStatus();
});

optForceControls.addEventListener('change', async () => {
  settings.forceVideoControls = optForceControls.checked;
  await chrome.storage.local.set({ forceVideoControls: settings.forceVideoControls });
  flashStatus();
});

optDefaultMute.addEventListener('change', async () => {
  settings.defaultMuteVideo = optDefaultMute.checked;
  await chrome.storage.local.set({ defaultMuteVideo: settings.defaultMuteVideo });
  flashStatus();
});

optAutoCleanEmbeds.addEventListener('change', async () => {
  settings.autoCleanEmbeds = optAutoCleanEmbeds.checked;
  await chrome.storage.local.set({ autoCleanEmbeds: settings.autoCleanEmbeds });
  flashStatus();
});

optVideoTools.addEventListener('change', async () => {
  settings.showVideoTools = optVideoTools.checked;
  await chrome.storage.local.set({ showVideoTools: settings.showVideoTools });
  flashStatus();
});

optToast.addEventListener('change', async () => {
  settings.showPopupToast = optToast.checked;
  await chrome.storage.local.set({ showPopupToast: settings.showPopupToast });
  flashStatus();
});

optLearnTrackers.addEventListener('change', async () => {
  settings.autoLearnTrackers = optLearnTrackers.checked;
  await syncExtensionRules({ autoLearnTrackers: settings.autoLearnTrackers });
  flashStatus();
});

optRejectCookies.addEventListener('change', async () => {
  settings.autoRejectCookies = optRejectCookies.checked;
  await chrome.storage.local.set({ autoRejectCookies: settings.autoRejectCookies });
  flashStatus();
});

clearLearnedBtn.addEventListener('click', async () => {
  settings.learnedTrackerDomains = [];
  settings.trackerSightings = {};
  await syncExtensionRules({ learnedTrackerDomains: [], trackerSightings: {} });
  renderLearnedTrackers();
  flashStatus('Learned trackers cleared');
});

addAllowlistBtn.addEventListener('click', async () => {
  const host = normalizeHostname(allowlistInput.value);
  if (!host) return;
  if (!settings.allowlistedDomains.includes(host)) {
    settings.allowlistedDomains.push(host);
    await syncExtensionRules({ allowlistedDomains: settings.allowlistedDomains });
    renderAllowlist();
    flashStatus(`Paused on ${host}`);
  }
  allowlistInput.value = '';
});

exportBtn.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'shieldblock-backup.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

importJsonBtn.addEventListener('click', () => importJsonFile.click());

importJsonFile.addEventListener('change', async () => {
  const file = importJsonFile.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    settings = { ...DEFAULT_SETTINGS, ...parsed };
    await syncExtensionRules(settings);
    await init();
    flashStatus('Backup restored');
  } catch {
    flashStatus('Invalid JSON backup');
  }
  importJsonFile.value = '';
});

// --- YouTube Setup Tab Logic ---
const extId = (typeof chrome !== 'undefined' && chrome.runtime?.id) || '<YOUR_32_CHAR_EXTENSION_ID>';
let currentOs = /Mac/i.test(navigator.platform || navigator.userAgent)
  ? 'mac'
  : (/Linux/i.test(navigator.platform || navigator.userAgent) ? 'linux' : 'win');

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    const orig = btn.textContent;
    btn.textContent = 'Copied ✓';
    setTimeout(() => { btn.textContent = orig; }, 1400);
  } catch {
    flashStatus('Copy failed');
  }
}

function renderYtSetupForOs(os) {
  currentOs = os;
  for (const b of osTabBtns) b.classList.toggle('active', b.dataset.os === os);
  if (ytExtIdInput) ytExtIdInput.value = extId;

  const hostPath = os === 'win'
    ? 'C:\\path\\to\\yt-dpl-lite-rs\\target\\release\\yt-native-host.exe'
    : '/usr/local/bin/yt-native-host';

  const manifestObj = {
    name: 'com.shieldblock.ytdlp',
    description: 'ShieldBlock Rust native host for fast YouTube downloads',
    path: hostPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extId}/`]
  };
  const manifestJson = JSON.stringify(manifestObj, null, 2);

  if (ytManifestJsonEl) ytManifestJsonEl.textContent = manifestJson;

  if (os === 'win') {
    ytPrereqHint.innerHTML = 'Prerequisites: <strong>Rust</strong> (<code>cargo build --release</code>) + optional <strong>FFmpeg</strong> (<code>winget install Gyan.FFmpeg</code> for 1080p MP4 merge &amp; Clip ranges).';
    ytBuildCmdEl.textContent = 'git clone https://github.com/sarifhidayat-lab/yt-dpl-lite-rs\ncd yt-dpl-lite-rs\ncargo build --release';
    ytRegCmdEl.textContent = `powershell -ExecutionPolicy Bypass -File scripts\\install-host.ps1 -ExtensionId ${extId}`;
  } else if (os === 'mac') {
    ytPrereqHint.innerHTML = 'Prerequisites: <strong>Rust</strong> (<code>cargo build --release</code>) + optional <strong>FFmpeg</strong> (<code>brew install ffmpeg</code> for 1080p MP4 merge &amp; Clip ranges).';
    ytBuildCmdEl.textContent = 'cd yt-dpl-lite-rs\ncargo build --release\nsudo cp target/release/yt-native-host /usr/local/bin/yt-native-host\nchmod +x /usr/local/bin/yt-native-host';
    ytRegCmdEl.textContent = [
      'for d in "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts" "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"; do',
      '  mkdir -p "$d"',
      '  cat > "$d/com.shieldblock.ytdlp.json" <<\'EOF\'',
      manifestJson,
      'EOF',
      'done'
    ].join('\n');
  } else {
    ytPrereqHint.innerHTML = 'Prerequisites: <strong>Rust</strong> (<code>cargo build --release</code>) + optional <strong>FFmpeg</strong> (<code>sudo apt install ffmpeg</code> for 1080p MP4 merge &amp; Clip ranges).';
    ytBuildCmdEl.textContent = 'cd yt-dpl-lite-rs\ncargo build --release\nsudo cp target/release/yt-native-host /usr/local/bin/yt-native-host\nchmod +x /usr/local/bin/yt-native-host';
    ytRegCmdEl.textContent = [
      'for d in "$HOME/.config/google-chrome/NativeMessagingHosts" "$HOME/.config/chromium/NativeMessagingHosts" "$HOME/.config/microsoft-edge/NativeMessagingHosts"; do',
      '  mkdir -p "$d"',
      '  cat > "$d/com.shieldblock.ytdlp.json" <<\'EOF\'',
      manifestJson,
      'EOF',
      'done'
    ].join('\n');
  }
}

async function checkNativeHostStatus() {
  if (!ytHostPill || !ytHostDetail) return;
  ytHostPill.className = 'status-pill pending';
  ytHostPill.textContent = 'Checking...';
  ytHostDetail.textContent = 'Pinging com.shieldblock.ytdlp...';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'BG_NATIVE_PING' });
    if (res && res.ok) {
      ytHostPill.className = 'status-pill ok';
      ytHostPill.textContent = 'Connected ✓';
      const ver = res.version || res.ytdlp || 'ready';
      ytHostDetail.textContent = `Native host responding (${ver}). Fast 1-click YouTube downloads are active.`;
    } else {
      ytHostPill.className = 'status-pill err';
      ytHostPill.textContent = 'Not Connected';
      ytHostDetail.textContent = res?.error || 'Native host manifest not registered yet — follow Step 2 below.';
    }
  } catch (err) {
    ytHostPill.className = 'status-pill err';
    ytHostPill.textContent = 'Not Connected';
    ytHostDetail.textContent = err?.message || 'Unable to reach service worker.';
  }
}

function switchPageTab(tab) {
  const isYt = tab === 'yt-setup';
  panelSettings.hidden = isYt;
  panelYtSetup.hidden = !isYt;
  tabSettingsBtn.classList.toggle('active', !isYt);
  tabYtSetupBtn.classList.toggle('active', isYt);
  tabSettingsBtn.setAttribute('aria-selected', String(!isYt));
  tabYtSetupBtn.setAttribute('aria-selected', String(isYt));
  if (isYt) {
    renderYtSetupForOs(currentOs);
    checkNativeHostStatus();
  }
}

tabSettingsBtn?.addEventListener('click', () => {
  history.replaceState(null, '', '#settings');
  switchPageTab('settings');
});
tabYtSetupBtn?.addEventListener('click', () => {
  history.replaceState(null, '', '#yt-setup');
  switchPageTab('yt-setup');
});
for (const b of osTabBtns) {
  b.addEventListener('click', () => renderYtSetupForOs(b.dataset.os));
}
ytPingBtn?.addEventListener('click', checkNativeHostStatus);
ytCopyIdBtn?.addEventListener('click', () => copyText(extId, ytCopyIdBtn));
ytCopyBuildBtn?.addEventListener('click', () => copyText(ytBuildCmdEl.textContent, ytCopyBuildBtn));
ytCopyRegBtn?.addEventListener('click', () => copyText(ytRegCmdEl.textContent, ytCopyRegBtn));
ytCopyManifestBtn?.addEventListener('click', () => copyText(ytManifestJsonEl.textContent, ytCopyManifestBtn));

if (location.hash === '#yt-setup') {
  switchPageTab('yt-setup');
} else {
  renderYtSetupForOs(currentOs);
}

init();
