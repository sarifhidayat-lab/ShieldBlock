import { DEFAULT_SETTINGS, isDomainMatch, normalizeHostname } from '../shared/defaults.js';
import { syncExtensionRules } from '../shared/dnr.js';

const masterToggle = document.getElementById('master-toggle');
const siteHostEl = document.getElementById('site-host');
const siteStatusEl = document.getElementById('site-status');
const pauseSiteBtn = document.getElementById('pause-site-btn');
const statPopupsEl = document.getElementById('stat-popups');
const statVideoEl = document.getElementById('stat-video');
const statElementsEl = document.getElementById('stat-elements');
const popupModeEl = document.getElementById('popup-mode');
const ytAdSkipEl = document.getElementById('yt-ad-skip');
const rejectCookiesEl = document.getElementById('reject-cookies');
const videoGuardEl = document.getElementById('video-guard');
const forceControlsEl = document.getElementById('force-controls');
const defaultMuteEl = document.getElementById('default-mute');
const autoCleanEmbedsEl = document.getElementById('auto-clean-embeds');
const videoToolsEl = document.getElementById('video-tools');
const lazyMediaEl = document.getElementById('lazy-media');
const viewportRenderEl = document.getElementById('viewport-render');
const perfSummaryEl = document.getElementById('perf-summary');
const pickBtn = document.getElementById('pick-btn');
const restoreVideoBtn = document.getElementById('restore-video-btn');
const actionFeedbackEl = document.getElementById('action-feedback');
const ruleInput = document.getElementById('rule-input');
const addRuleBtn = document.getElementById('add-rule-btn');
const siteRulesList = document.getElementById('site-rules-list');
const openOptionsBtn = document.getElementById('open-options-btn');
const openYtSetupBtn = document.getElementById('open-yt-setup-btn');
const tabShieldBtn = document.getElementById('tab-shield');
const tabDownloadsBtn = document.getElementById('tab-downloads');
const panelShield = document.getElementById('panel-shield');
const panelDownloads = document.getElementById('panel-downloads');
const dlCountBadge = document.getElementById('dl-count-badge');
const dlUrlInput = document.getElementById('dl-url-input');
const dlStartUrlBtn = document.getElementById('dl-start-url-btn');
const dlQualityEl = document.getElementById('dl-quality');
const dlStartTimeEl = document.getElementById('dl-start-time');
const dlEndTimeEl = document.getElementById('dl-end-time');
const dlClearRangeBtn = document.getElementById('dl-clear-range-btn');
const dlPauseAllBtn = document.getElementById('dl-pause-all-btn');
const dlResumeAllBtn = document.getElementById('dl-resume-all-btn');
const dlClearDoneBtn = document.getElementById('dl-clear-done-btn');
const dlListEl = document.getElementById('dl-list');

let activeTab = null;
let currentHost = '';
let isScriptablePage = false;
let settings = { ...DEFAULT_SETTINGS };
let dlPollTimer = null;

function showFeedback(text) {
  actionFeedbackEl.textContent = text;
  actionFeedbackEl.hidden = false;
}

function isUrlScriptable(url) {
  if (!url) return false;
  if (url.startsWith('https://chromewebstore.google.com') || url.startsWith('https://chrome.google.com/webstore')) {
    return false;
  }
  return url.startsWith('http://') || url.startsWith('https://') || url.startsWith('file://');
}

async function queryAllFrameStats(tabId) {
  const totals = { popupsBlocked: 0, elementsRemoved: 0, videoAdsCleaned: 0, hasVideo: false };
  try {
    const frames = await chrome.webNavigation.getAllFrames({ tabId });
    const frameIds = frames && frames.length ? frames.map((f) => f.frameId) : [0];
    const results = await Promise.allSettled(
      frameIds.map((frameId) => chrome.tabs.sendMessage(tabId, { type: 'GET_PAGE_STATS' }, { frameId }))
    );
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) {
        totals.popupsBlocked += r.value.popupsBlocked || 0;
        totals.elementsRemoved += r.value.elementsRemoved || 0;
        totals.videoAdsCleaned += r.value.videoAdsCleaned || 0;
        if (r.value.hasVideo) totals.hasVideo = true;
      }
    }
  } catch {
    // Restricted page or content script not loaded yet
  }
  return totals;
}

function renderSiteRules() {
  siteRulesList.innerHTML = '';
  const lines = (settings.customFiltersText || '').split(/\r?\n/);
  const matching = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('!')) continue;
    if (currentHost && (line.startsWith(`${currentHost}##`) || line.startsWith(`${currentHost}#@#`) || line.includes(currentHost))) {
      matching.push(line);
    }
  }

  for (const rule of matching.slice(0, 8)) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.className = 'rule-text';
    span.textContent = rule;
    span.title = rule;

    const del = document.createElement('button');
    del.className = 'del-btn';
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Remove rule';
    del.addEventListener('click', async () => {
      const updated = (settings.customFiltersText || '')
        .split(/\r?\n/)
        .filter((l) => l.trim() !== rule)
        .join('\n');
      settings.customFiltersText = updated;
      await syncExtensionRules({ customFiltersText: updated });
      renderSiteRules();
    });

    li.append(span, del);
    siteRulesList.appendChild(li);
  }
}

function renderState() {
  masterToggle.checked = Boolean(settings.enabled);
  popupModeEl.value = settings.popupBlockMode || 'balanced';
  if (ytAdSkipEl) ytAdSkipEl.checked = settings.autoSkipYoutubeAds !== false;
  if (rejectCookiesEl) rejectCookiesEl.checked = settings.autoRejectCookies !== false;
  videoGuardEl.checked = settings.videoClickGuard !== false;
  forceControlsEl.checked = settings.forceVideoControls !== false;
  defaultMuteEl.checked = settings.defaultMuteVideo !== false;
  autoCleanEmbedsEl.checked = settings.autoCleanEmbeds !== false;
  videoToolsEl.checked = settings.showVideoTools !== false;
  lazyMediaEl.checked = settings.lazyLoadMedia !== false;
  viewportRenderEl.value = settings.viewportRenderMode || 'css';
  if (dlQualityEl) dlQualityEl.value = settings.preferredHlsQuality || 'best';
  if (dlStartTimeEl) dlStartTimeEl.value = settings.hlsStartTime || '';
  if (dlEndTimeEl) dlEndTimeEl.value = settings.hlsEndTime || '';

  const isAllowlisted = currentHost && (settings.allowlistedDomains || []).some((d) => isDomainMatch(currentHost, d));
  if (!settings.enabled) {
    siteStatusEl.textContent = 'Disabled';
    siteStatusEl.className = 'status-pill paused';
  } else if (isAllowlisted) {
    siteStatusEl.textContent = 'Paused on site';
    siteStatusEl.className = 'status-pill paused';
  } else {
    siteStatusEl.textContent = 'Protected';
    siteStatusEl.className = 'status-pill active';
  }

  pauseSiteBtn.textContent = isAllowlisted ? 'Resume on site' : 'Pause on this site';
  pauseSiteBtn.disabled = !currentHost;
  pickBtn.disabled = !isScriptablePage;
  restoreVideoBtn.disabled = !isScriptablePage;
  renderSiteRules();
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab || null;
  isScriptablePage = isUrlScriptable(activeTab?.url || '');
  currentHost = normalizeHostname(activeTab?.url || '');
  siteHostEl.textContent = currentHost || (activeTab?.url?.startsWith('file://') ? 'Local file' : 'Browser page');

  settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  renderState();
  await refreshDownloads();

  if (activeTab && isScriptablePage) {
    const stats = await queryAllFrameStats(activeTab.id);
    statPopupsEl.textContent = String(stats.popupsBlocked);
    statVideoEl.textContent = String(stats.videoAdsCleaned);
    statElementsEl.textContent = String(stats.elementsRemoved);

    try {
      const perf = await chrome.tabs.sendMessage(activeTab.id, { type: 'GET_PERF_STATS' }, { frameId: 0 });
      if (perf && (perf.lazyMediaCount > 0 || perf.deferredBlocksCount > 0)) {
        perfSummaryEl.textContent = `⚡ ${perf.lazyMediaCount} lazy media • ${perf.deferredBlocksCount} offscreen blocks deferred`;
        perfSummaryEl.hidden = false;
      }
    } catch {
      // Ignore if perf-optimizer hasn't initialized yet
    }
  }
}

masterToggle.addEventListener('change', async () => {
  settings.enabled = masterToggle.checked;
  await syncExtensionRules({ enabled: settings.enabled });
  renderState();
});

pauseSiteBtn.addEventListener('click', async () => {
  if (!currentHost) return;
  const list = [...(settings.allowlistedDomains || [])];
  const idx = list.findIndex((d) => isDomainMatch(currentHost, d));
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.push(currentHost);
  }
  settings.allowlistedDomains = list;
  await syncExtensionRules({ allowlistedDomains: list });
  renderState();
});

popupModeEl.addEventListener('change', async () => {
  settings.popupBlockMode = popupModeEl.value;
  await chrome.storage.local.set({ popupBlockMode: settings.popupBlockMode });
});

ytAdSkipEl.addEventListener('change', async () => {
  settings.autoSkipYoutubeAds = ytAdSkipEl.checked;
  await chrome.storage.local.set({ autoSkipYoutubeAds: settings.autoSkipYoutubeAds });
});

rejectCookiesEl.addEventListener('change', async () => {
  settings.autoRejectCookies = rejectCookiesEl.checked;
  await chrome.storage.local.set({ autoRejectCookies: settings.autoRejectCookies });
});

videoGuardEl.addEventListener('change', async () => {
  settings.videoClickGuard = videoGuardEl.checked;
  await chrome.storage.local.set({ videoClickGuard: settings.videoClickGuard });
});

forceControlsEl.addEventListener('change', async () => {
  settings.forceVideoControls = forceControlsEl.checked;
  await chrome.storage.local.set({ forceVideoControls: settings.forceVideoControls });
});

defaultMuteEl.addEventListener('change', async () => {
  settings.defaultMuteVideo = defaultMuteEl.checked;
  await chrome.storage.local.set({ defaultMuteVideo: settings.defaultMuteVideo });
});

autoCleanEmbedsEl.addEventListener('change', async () => {
  settings.autoCleanEmbeds = autoCleanEmbedsEl.checked;
  await chrome.storage.local.set({ autoCleanEmbeds: settings.autoCleanEmbeds });
});

videoToolsEl.addEventListener('change', async () => {
  settings.showVideoTools = videoToolsEl.checked;
  await chrome.storage.local.set({ showVideoTools: settings.showVideoTools });
});

lazyMediaEl.addEventListener('change', async () => {
  settings.lazyLoadMedia = lazyMediaEl.checked;
  await chrome.storage.local.set({ lazyLoadMedia: settings.lazyLoadMedia });
});

viewportRenderEl.addEventListener('change', async () => {
  settings.viewportRenderMode = viewportRenderEl.value;
  await chrome.storage.local.set({ viewportRenderMode: settings.viewportRenderMode });
});

pickBtn.addEventListener('click', async () => {
  if (!activeTab || !isScriptablePage) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      files: ['content/element-picker.js']
    });
    window.close();
  } catch (err) {
    showFeedback(`Could not start picker: ${err.message}`);
  }
});

restoreVideoBtn.addEventListener('click', async () => {
  if (!activeTab || !isScriptablePage) return;
  try {
    const frames = await chrome.webNavigation.getAllFrames({ tabId: activeTab.id });
    const frameIds = frames && frames.length ? frames.map((f) => f.frameId) : [0];
    const results = await Promise.allSettled(
      frameIds.map((frameId) => chrome.tabs.sendMessage(activeTab.id, { type: 'RESTORE_VIDEO' }, { frameId }))
    );
    let fixedVideos = 0;
    let removedOverlays = 0;
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) {
        fixedVideos += r.value.fixedVideos || 0;
        removedOverlays += r.value.removedOverlays || 0;
      }
    }
    if (fixedVideos === 0) {
      showFeedback('No <video> player detected on this page.');
    } else {
      showFeedback(`Clean Player active on ${fixedVideos} video${fixedVideos === 1 ? '' : 's'} (${removedOverlays} layers stripped).`);
      const stats = await queryAllFrameStats(activeTab.id);
      statVideoEl.textContent = String(stats.videoAdsCleaned);
    }
  } catch {
    showFeedback('Reload the page and try again.');
  }
});

addRuleBtn.addEventListener('click', async () => {
  const raw = ruleInput.value.trim();
  if (!raw) return;

  // Detect if user entered raw uBO rule vs plain CSS selector
  const looksLikeUbo = raw.startsWith('||') || raw.startsWith('@@') || raw.includes('##') || raw.includes('#@#') || raw.includes('$');
  let uboLine = raw;
  if (!looksLikeUbo) {
    // Validate CSS selector before saving
    try {
      document.createDocumentFragment().querySelector(raw);
    } catch {
      showFeedback('Invalid CSS selector syntax.');
      return;
    }
    uboLine = currentHost ? `${currentHost}##${raw}` : `##${raw}`;
  }

  const lines = (settings.customFiltersText || '').split(/\r?\n/);
  if (!lines.includes(uboLine)) {
    lines.push(uboLine);
  }
  settings.customFiltersText = lines.join('\n');
  await syncExtensionRules({ customFiltersText: settings.customFiltersText });
  ruleInput.value = '';
  showFeedback(`Added: ${uboLine}`);
  renderSiteRules();
});

ruleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addRuleBtn.click();
});

openOptionsBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

if (openYtSetupBtn) {
  openYtSetupBtn.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#yt-setup') });
  });
}

// --- Download Manager Tab ---
function switchTab(name) {
  const isDl = name === 'downloads';
  tabShieldBtn.classList.toggle('active', !isDl);
  tabShieldBtn.setAttribute('aria-selected', String(!isDl));
  tabDownloadsBtn.classList.toggle('active', isDl);
  tabDownloadsBtn.setAttribute('aria-selected', String(isDl));
  panelShield.hidden = isDl;
  panelDownloads.hidden = !isDl;

  clearInterval(dlPollTimer);
  if (isDl) {
    refreshDownloads();
    dlPollTimer = setInterval(refreshDownloads, 600);
  }
}

tabShieldBtn.addEventListener('click', () => switchTab('shield'));
tabDownloadsBtn.addEventListener('click', () => switchTab('downloads'));

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

async function syncDirectDownloadItems(items) {
  let dirty = false;
  for (const item of items) {
    if (item.type !== 'direct' || !item.chromeDownloadId) continue;
    try {
      const [dl] = await chrome.downloads.search({ id: item.chromeDownloadId });
      if (!dl) continue;
      const total = dl.totalBytes > 0 ? dl.totalBytes : 0;
      const pct = total > 0 ? Math.min(100, Math.round((dl.bytesReceived / total) * 100)) : (dl.state === 'complete' ? 100 : 0);
      let nextStatus = item.status;
      if (dl.state === 'complete') nextStatus = 'completed';
      else if (dl.state === 'interrupted') nextStatus = 'error';
      else if (dl.paused) nextStatus = 'paused';
      else if (dl.state === 'in_progress') nextStatus = 'downloading';

      const detail = total > 0
        ? `${formatBytes(dl.bytesReceived)} / ${formatBytes(total)}`
        : formatBytes(dl.bytesReceived);

      if (item.status !== nextStatus || item.progress !== pct || item.detail !== detail) {
        item.status = nextStatus;
        item.progress = pct;
        item.detail = detail;
        dirty = true;
      }
    } catch {}
  }
  if (dirty) {
    await chrome.storage.local.set({ downloadItems: items });
  }
  return items;
}

async function handleDownloadAction(item, action) {
  const { downloadItems = [] } = await chrome.storage.local.get({ downloadItems: [] });

  if (item.type === 'record') {
    const targetTabId = item.tabId ?? activeTab?.id;
    const targetFrameId = item.frameId ?? 0;
    if (action === 'pause' && targetTabId) {
      await chrome.tabs.sendMessage(targetTabId, { type: 'HLS_CMD', action: 'stop_record', taskId: item.id }, { frameId: targetFrameId }).catch(() => {});
    } else if (action === 'remove') {
      if (targetTabId) {
        await chrome.tabs.sendMessage(targetTabId, { type: 'HLS_CMD', action: 'cancel_record', taskId: item.id }, { frameId: targetFrameId }).catch(() => {});
      }
      await chrome.runtime.sendMessage({ type: 'REMOVE_DOWNLOAD', taskId: item.id }).catch(() => {});
    }
  } else if (item.type === 'hls') {
    if (item.bgOffscreen) {
      await chrome.runtime.sendMessage({
        type: 'BG_HLS_CMD',
        action,
        taskId: item.id,
        url: item.url,
        filename: item.filename
      }).catch(() => {});
    } else {
      const targetTabId = item.tabId ?? activeTab?.id;
      const targetFrameId = item.frameId ?? 0;
      if (action === 'remove') {
        if (targetTabId) {
          await chrome.tabs.sendMessage(targetTabId, { type: 'HLS_CMD', action: 'remove', taskId: item.id }, { frameId: targetFrameId }).catch(() => {});
        }
        await chrome.runtime.sendMessage({ type: 'REMOVE_DOWNLOAD', taskId: item.id }).catch(() => {});
      } else if (action === 'pause' && targetTabId) {
        await chrome.tabs.sendMessage(targetTabId, { type: 'HLS_CMD', action: 'pause', taskId: item.id }, { frameId: targetFrameId }).catch(() => {});
      } else if (action === 'resume' && targetTabId) {
        await chrome.tabs.sendMessage(targetTabId, { type: 'HLS_CMD', action: 'resume', taskId: item.id, url: item.url }, { frameId: targetFrameId }).catch(() => {});
      }
    }
  } else if (item.type === 'ytdlp') {
    if (action === 'pause' || action === 'remove') {
      await chrome.runtime.sendMessage({ type: 'BG_NATIVE_YTDLP_CANCEL', taskId: item.id }).catch(() => {});
      if (action === 'remove') {
        await chrome.runtime.sendMessage({ type: 'REMOVE_DOWNLOAD', taskId: item.id }).catch(() => {});
      } else {
        await chrome.runtime.sendMessage({
          type: 'UPSERT_DOWNLOAD',
          record: { id: item.id, status: 'paused', speedMBps: 0, detail: 'Stopped' }
        }).catch(() => {});
      }
    } else if (action === 'resume' && item.url) {
      await chrome.runtime.sendMessage({
        type: 'BG_NATIVE_YTDLP_START',
        taskId: item.id,
        url: item.url,
        baseTitle: item.filename,
        preferredQuality: item.quality || settings.preferredHlsQuality || 'best',
        startTime: item.startTime || '',
        endTime: item.endTime || ''
      }).catch(() => {});
    }
  } else if (item.type === 'direct') {
    if (action === 'pause' && item.chromeDownloadId) {
      await chrome.downloads.pause(item.chromeDownloadId).catch(() => {});
    } else if (action === 'resume') {
      if (item.status === 'paused' && item.chromeDownloadId) {
        await chrome.downloads.resume(item.chromeDownloadId).catch(async () => {
          await chrome.runtime.sendMessage({ type: 'DOWNLOAD_VIDEO', url: item.url, filename: item.filename });
        });
      } else if (item.url) {
        await chrome.runtime.sendMessage({ type: 'DOWNLOAD_VIDEO', url: item.url, filename: item.filename });
      }
    } else if (action === 'remove') {
      if (item.chromeDownloadId && (item.status === 'downloading' || item.status === 'paused')) {
        await chrome.downloads.cancel(item.chromeDownloadId).catch(() => {});
      }
      await chrome.runtime.sendMessage({ type: 'REMOVE_DOWNLOAD', taskId: item.id }).catch(() => {});
    }
  }

  await refreshDownloads();
}

async function refreshDownloads() {
  const { downloadItems = [] } = await chrome.storage.local.get({ downloadItems: [] });
  const items = await syncDirectDownloadItems([...downloadItems]);

  const activeCount = items.filter((i) => i.status === 'downloading' || i.status === 'paused').length;
  if (items.length > 0) {
    dlCountBadge.textContent = String(activeCount || items.length);
    dlCountBadge.hidden = false;
  } else {
    dlCountBadge.hidden = true;
  }

  if (panelDownloads.hidden) return;

  dlListEl.innerHTML = '';
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'dl-empty';
    empty.textContent = 'No downloads yet. Click Download on any video or paste a URL above.';
    dlListEl.appendChild(empty);
    return;
  }

  for (const item of items) {
    const card = document.createElement('div');
    card.className = 'dl-card';

    const head = document.createElement('div');
    head.className = 'dl-head';
    const name = document.createElement('span');
    name.className = 'dl-name';
    name.textContent = item.filename || 'video';
    name.title = item.url || '';
    const tag = document.createElement('span');
    tag.className = 'dl-tag';
    tag.textContent = item.type === 'ytdlp'
      ? 'Rust native host 10x'
      : (item.type === 'hls' ? 'HLS 10x' : (item.type === 'record' ? 'Live Rec' : 'Direct'));
    head.append(name, tag);

    const track = document.createElement('div');
    track.className = 'dl-progress-track';
    const fill = document.createElement('div');
    fill.className = 'dl-progress-fill';
    if (item.status === 'completed') fill.classList.add('done');
    else if (item.status === 'paused') fill.classList.add('paused');
    else if (item.status === 'error') fill.classList.add('error');
    const pct = Math.max(0, Math.min(100, Math.round(Number(item.progress) || 0)));
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    const metaRow = document.createElement('div');
    metaRow.className = 'dl-meta-row';
    const info = document.createElement('span');
    const speedStr = item.status === 'downloading' && item.speedMBps > 0 ? ` · ${item.speedMBps} MB/s` : '';
    info.textContent = `${item.status} · ${pct}%${speedStr}${item.detail ? ` (${item.detail})` : ''}`;

    const actions = document.createElement('div');
    actions.className = 'dl-actions';

    if (item.status === 'downloading') {
      const pauseBtn = document.createElement('button');
      pauseBtn.className = 'btn btn-sm btn-warn';
      pauseBtn.type = 'button';
      pauseBtn.textContent = (item.type === 'record' || item.type === 'ytdlp') ? 'Stop' : 'Pause';
      pauseBtn.addEventListener('click', () => handleDownloadAction(item, 'pause'));
      actions.appendChild(pauseBtn);
    } else if (item.status === 'paused' || item.status === 'error') {
      const resumeBtn = document.createElement('button');
      resumeBtn.className = 'btn btn-sm btn-primary';
      resumeBtn.type = 'button';
      resumeBtn.textContent = item.status === 'paused' ? 'Resume' : 'Retry';
      resumeBtn.addEventListener('click', () => handleDownloadAction(item, 'resume'));
      actions.appendChild(resumeBtn);

      if (item.status === 'error') {
        const copyBtn = document.createElement('button');
        copyBtn.className = 'btn btn-sm';
        copyBtn.type = 'button';
        copyBtn.textContent = 'Copy';
        copyBtn.title = 'Copy error message & details';
        copyBtn.addEventListener('click', async () => {
          const text = [
            `File: ${item.filename || 'video'}`,
            `Type: ${item.type || 'unknown'}`,
            `Status: ${item.status} (${pct}%)`,
            `Error: ${item.detail || 'Unknown error'}`,
            item.url ? `URL: ${item.url}` : ''
          ].filter(Boolean).join('\n');
          try {
            await navigator.clipboard.writeText(text);
            copyBtn.textContent = 'Copied ✓';
            setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
          } catch {
            copyBtn.textContent = 'Failed';
            setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
          }
        });
        actions.appendChild(copyBtn);
      }
    } else if (item.status === 'completed' && (item.chromeDownloadId || item.filePath)) {
      const openBtn = document.createElement('button');
      openBtn.className = 'btn btn-sm btn-primary';
      openBtn.type = 'button';
      openBtn.textContent = 'Open';
      openBtn.title = 'Open downloaded file';
      openBtn.addEventListener('click', () => {
        if (item.filePath) chrome.runtime.sendMessage({ type: 'OPEN_NATIVE_PATH', filePath: item.filePath, showInFolder: false });
        else chrome.downloads.open(item.chromeDownloadId);
      });
      const folderBtn = document.createElement('button');
      folderBtn.className = 'btn btn-sm';
      folderBtn.type = 'button';
      folderBtn.textContent = 'Folder';
      folderBtn.title = 'Show in folder';
      folderBtn.addEventListener('click', () => {
        if (item.filePath) chrome.runtime.sendMessage({ type: 'OPEN_NATIVE_PATH', filePath: item.filePath, showInFolder: true });
        else chrome.downloads.show(item.chromeDownloadId);
      });
      actions.append(openBtn, folderBtn);
    }

    const rmBtn = document.createElement('button');
    rmBtn.className = 'btn btn-sm btn-danger';
    rmBtn.type = 'button';
    rmBtn.textContent = '×';
    rmBtn.title = 'Remove';
    rmBtn.addEventListener('click', () => handleDownloadAction(item, 'remove'));
    actions.appendChild(rmBtn);

    metaRow.append(info, actions);
    card.append(head, track, metaRow);
    dlListEl.appendChild(card);
  }
}

dlStartUrlBtn.addEventListener('click', async () => {
  const url = dlUrlInput.value.trim();
  if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) return;
  if (/^https?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(url)) {
    const baseTitle = (activeTab?.title || 'YouTube Video').replace(/\s*-\s*YouTube$/i, '').trim();
    const res = await chrome.runtime.sendMessage({
      type: 'BG_NATIVE_YTDLP_START',
      url,
      baseTitle,
      preferredQuality: settings.preferredHlsQuality || 'best',
      startTime: settings.hlsStartTime || '',
      endTime: settings.hlsEndTime || ''
    });
    if (res && res.ok) {
      dlUrlInput.value = '';
      await refreshDownloads();
      return;
    }
    const ytRes = await chrome.runtime.sendMessage({
      type: 'BG_HLS_START',
      mode: 'youtube',
      ext: (settings.preferredHlsQuality || 'best') === 'audio-m4a' ? 'm4a' : 'mp4',
      url,
      baseTitle,
      preferredQuality: settings.preferredHlsQuality || 'best',
      startTime: settings.hlsStartTime || '',
      endTime: settings.hlsEndTime || ''
    });
    if (ytRes && ytRes.ok) {
      dlUrlInput.value = '';
      await refreshDownloads();
      return;
    }
  }
  if (/\.m3u8(\?|#|$)/i.test(url)) {
    await chrome.runtime.sendMessage({
      type: 'BG_HLS_START',
      url,
      baseTitle: activeTab?.title || 'video',
      preferredQuality: settings.preferredHlsQuality || 'best',
      startTime: settings.hlsStartTime || '',
      endTime: settings.hlsEndTime || ''
    }).catch(() => {});
  } else {
    await chrome.runtime.sendMessage({ type: 'DOWNLOAD_VIDEO', url });
  }
  dlUrlInput.value = '';
  await refreshDownloads();
});

dlUrlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') dlStartUrlBtn.click();
});

dlQualityEl.addEventListener('change', async () => {
  settings.preferredHlsQuality = dlQualityEl.value;
  await chrome.storage.local.set({ preferredHlsQuality: settings.preferredHlsQuality });
});

dlStartTimeEl.addEventListener('change', async () => {
  settings.hlsStartTime = dlStartTimeEl.value.trim();
  await chrome.storage.local.set({ hlsStartTime: settings.hlsStartTime });
});

dlEndTimeEl.addEventListener('change', async () => {
  settings.hlsEndTime = dlEndTimeEl.value.trim();
  await chrome.storage.local.set({ hlsEndTime: settings.hlsEndTime });
});

dlClearRangeBtn.addEventListener('click', async () => {
  dlStartTimeEl.value = '';
  dlEndTimeEl.value = '';
  settings.hlsStartTime = '';
  settings.hlsEndTime = '';
  await chrome.storage.local.set({ hlsStartTime: '', hlsEndTime: '' });
});

dlPauseAllBtn.addEventListener('click', async () => {
  const { downloadItems = [] } = await chrome.storage.local.get({ downloadItems: [] });
  for (const item of downloadItems) {
    if (item.status === 'downloading') {
      await handleDownloadAction(item, 'pause');
    }
  }
});

dlResumeAllBtn.addEventListener('click', async () => {
  const { downloadItems = [] } = await chrome.storage.local.get({ downloadItems: [] });
  for (const item of downloadItems) {
    if (item.status === 'paused' || item.status === 'error') {
      await handleDownloadAction(item, 'resume');
    }
  }
});

dlClearDoneBtn.addEventListener('click', async () => {
  const { downloadItems = [] } = await chrome.storage.local.get({ downloadItems: [] });
  const remaining = downloadItems.filter((i) => i.status === 'downloading' || i.status === 'paused');
  await chrome.storage.local.set({ downloadItems: remaining });
  await refreshDownloads();
});

init();
