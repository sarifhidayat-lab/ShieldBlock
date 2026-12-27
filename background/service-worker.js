import { DEFAULT_SETTINGS, FALLBACK_POPUP_DOMAINS, SAFE_THIRD_PARTY_DOMAINS, isDomainMatch, normalizeHostname } from '../shared/defaults.js';
import { syncExtensionRules } from '../shared/dnr.js';

// Minimal event-only Service Worker:
// 1) Seeds defaults & enables native C++ DNR badge count on install.
// 2) Guards against bypassed popup tabs ONLY when a page actually opens a new target tab.

async function cleanupStaleDownloadsOnBoot() {
  await mutateDownloadItems((items) =>
    items.map((item) => {
      if (item.status === 'downloading') {
        return {
          ...item,
          status: item.type === 'record' ? 'error' : 'paused',
          speedMBps: 0,
          detail: item.type === 'record' ? 'Interrupted (browser restarted)' : 'Paused (click Resume)'
        };
      }
      return item;
    })
  );
}

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const existing = await chrome.storage.local.get(null);
    const merged = { ...DEFAULT_SETTINGS, ...existing };
    await chrome.storage.local.set(merged);
    await syncExtensionRules(merged);
    await cleanupStaleDownloadsOnBoot();
    await chrome.declarativeNetRequest.setExtensionActionOptions({
      displayActionCountAsBadgeText: true
    });
  } catch (err) {
    console.error('[ShieldBlock] Install init error:', err);
  }
});

chrome.runtime.onStartup.addListener(() => {
  cleanupStaleDownloadsOnBoot().catch(() => {});
});

chrome.webNavigation.onCreatedNavigationTarget.addListener(async (details) => {
  try {
    if (!details || !details.tabId || !details.sourceTabId) return;
    const targetUrl = details.url || '';
    if (!targetUrl || targetUrl === 'about:blank' || targetUrl.startsWith('chrome://') || targetUrl.startsWith('chrome-extension://')) {
      return;
    }

    const settings = await chrome.storage.local.get({
      enabled: true,
      popupBlockMode: 'balanced',
      allowlistedDomains: [],
      compiledCustomPopups: []
    });

    if (!settings.enabled || settings.popupBlockMode === 'off') return;

    let sourceTab;
    try {
      sourceTab = await chrome.tabs.get(details.sourceTabId);
    } catch {
      return;
    }

    const sourceHost = normalizeHostname(sourceTab?.url || '');
    const targetHost = normalizeHostname(targetUrl);
    if (!targetHost) return;

    // Never block if source site is allowlisted or target is same-site
    if (sourceHost) {
      if (isDomainMatch(targetHost, sourceHost) || isDomainMatch(sourceHost, targetHost)) return;
      if (settings.allowlistedDomains.some((d) => isDomainMatch(sourceHost, d))) return;
    }

    // Strict mode: close any cross-origin popup target from non-allowlisted sites
    if (settings.popupBlockMode === 'strict') {
      await chrome.tabs.remove(details.tabId).catch(() => {});
      return;
    }

    // Balanced mode: close if target matches known or custom uBO $popup rules
    const matchesKnown = FALLBACK_POPUP_DOMAINS.some((d) => isDomainMatch(targetHost, d));
    const matchesCustom = (settings.compiledCustomPopups || []).some((rule) => {
      if (!isDomainMatch(targetHost, rule.domain)) return false;
      if (rule.initiatorDomains?.length && sourceHost) {
        return rule.initiatorDomains.some((d) => isDomainMatch(sourceHost, d));
      }
      return true;
    });

    if (matchesKnown || matchesCustom) {
      await chrome.tabs.remove(details.tabId).catch(() => {});
    }
  } catch (err) {
    console.error('[ShieldBlock] Popup tab guard error:', err);
  }
});

// Serialized storage mutation queue prevents concurrent read-modify-write races on downloadItems
let dlQueue = Promise.resolve();
function mutateDownloadItems(mutator) {
  dlQueue = dlQueue.then(async () => {
    const { downloadItems = [] } = await chrome.storage.local.get({ downloadItems: [] });
    const next = mutator([...downloadItems]);
    if (Array.isArray(next)) {
      await chrome.storage.local.set({ downloadItems: next.slice(0, 30) });
      return next;
    }
    return downloadItems;
  }).catch(() => []);
  return dlQueue;
}

function upsertDownloadItem(record) {
  if (!record || !record.id) return Promise.resolve([]);
  return mutateDownloadItems((items) => {
    const idx = items.findIndex((i) => i.id === record.id);
    if (idx >= 0) items[idx] = { ...items[idx], ...record };
    else items.unshift(record);
    return items;
  });
}

// On-demand Offscreen Document lifecycle (created ONLY during active HLS downloads, closed safely after blob saves)
let offscreenCreating = null;
let offscreenCloseTimer = null;
const pendingOffscreenDownloadIds = new Set();

function cancelOffscreenClose() {
  if (offscreenCloseTimer) {
    clearTimeout(offscreenCloseTimer);
    offscreenCloseTimer = null;
  }
}

function scheduleOffscreenClose(delayMs = 3000) {
  cancelOffscreenClose();
  if (pendingOffscreenDownloadIds.size > 0) return;
  offscreenCloseTimer = setTimeout(() => {
    offscreenCloseTimer = null;
    if (pendingOffscreenDownloadIds.size === 0) {
      closeOffscreenDocumentIfOpen();
    }
  }, delayMs);
}

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta || !pendingOffscreenDownloadIds.has(delta.id)) return;
  const state = delta.state?.current;
  if (state === 'complete' || state === 'interrupted') {
    pendingOffscreenDownloadIds.delete(delta.id);
    if (pendingOffscreenDownloadIds.size === 0) {
      scheduleOffscreenClose(1500);
    }
  }
});

async function ensureOffscreenDocument() {
  cancelOffscreenClose();
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length > 0) return;
  if (offscreenCreating) {
    await offscreenCreating;
    return;
  }
  offscreenCreating = chrome.offscreen.createDocument({
    url: 'offscreen/hls-worker.html',
    reasons: ['BLOBS'],
    justification: 'Download HLS multi-segment streams and remux to MP4 in the background'
  });
  try {
    await offscreenCreating;
  } finally {
    offscreenCreating = null;
  }
}

async function closeOffscreenDocumentIfOpen() {
  try {
    const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (existing.length > 0) {
      await chrome.offscreen.closeDocument();
    }
  } catch {}
}

// --- On-Demand Rust Native Host Bridge (connects only during active downloads) ---
const NATIVE_HOST_NAME = 'com.shieldblock.ytdlp';
let nativePort = null;
const activeNativeTasks = new Map();

function disconnectNativeIfIdle() {
  if (activeNativeTasks.size === 0 && nativePort) {
    try { nativePort.disconnect(); } catch {}
    nativePort = null;
  }
}

function ensureNativePort() {
  if (nativePort) return nativePort;
  const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  nativePort = port;

  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object' || !msg.taskId) return;
    if (msg.type === 'PROGRESS') {
      upsertDownloadItem({
        id: msg.taskId,
        status: 'downloading',
        progress: Math.max(0, Math.min(100, Math.round(Number(msg.progress) || 0))),
        speedMBps: msg.speedMBps || 0,
        detail: msg.detail || 'Rust native host (10x)'
      });
    } else if (msg.type === 'DONE') {
      activeNativeTasks.delete(msg.taskId);
      upsertDownloadItem({
        id: msg.taskId,
        status: 'completed',
        progress: 100,
        speedMBps: 0,
        filename: msg.filename || undefined,
        filePath: msg.filePath || '',
        detail: 'Saved via Rust native host'
      });
      disconnectNativeIfIdle();
    } else if (msg.type === 'ERROR') {
      activeNativeTasks.delete(msg.taskId);
      upsertDownloadItem({
        id: msg.taskId,
        status: 'error',
        speedMBps: 0,
        detail: msg.error || 'Rust native host failed'
      });
      disconnectNativeIfIdle();
    } else if (msg.type === 'CANCELLED') {
      activeNativeTasks.delete(msg.taskId);
      disconnectNativeIfIdle();
    }
  });

  port.onDisconnect.addListener(() => {
    const errMsg = chrome.runtime.lastError?.message || 'Native host disconnected';
    nativePort = null;
    for (const taskId of activeNativeTasks.keys()) {
      upsertDownloadItem({
        id: taskId,
        status: 'error',
        speedMBps: 0,
        detail: errMsg.includes('not found') ? 'Install & register yt-native-host (see YouTube Setup)' : errMsg
      });
    }
    activeNativeTasks.clear();
  });

  return port;
}

function probeNativeHost() {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { type: 'PING' }, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(res || { ok: true });
        }
      });
    } catch (err) {
      resolve({ ok: false, error: err?.message || 'Native messaging unavailable' });
    }
  });
}

// Event-only video download & sender-info handler (wakes only on user download action)
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;
  if (message.target === 'offscreen') return false;

  if (message.type === 'BG_NATIVE_PING') {
    (async () => {
      sendResponse(await probeNativeHost());
    })();
    return true;
  }

  if (message.type === 'BG_NATIVE_YTDLP_START') {
    (async () => {
      try {
        const stored = await chrome.storage.local.get({
          preferredHlsQuality: 'best',
          hlsStartTime: '',
          hlsEndTime: ''
        });
        const quality = message.preferredQuality || stored.preferredHlsQuality || 'best';
        const startTime = message.startTime !== undefined ? message.startTime : (stored.hlsStartTime || '');
        const endTime = message.endTime !== undefined ? message.endTime : (stored.hlsEndTime || '');
        const taskId = message.taskId || `ytdlp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const ext = quality === 'audio-m4a' ? 'm4a' : 'mp4';
        const baseTitle = (message.baseTitle || sender.tab?.title || 'video').replace(/\s*-\s*YouTube$/i, '').trim() || 'video';
        const filename = `${baseTitle.slice(0, 80)} [${quality === 'audio-m4a' ? 'Audio' : quality}].${ext}`;

        await upsertDownloadItem({
          id: taskId,
          type: 'ytdlp',
          filename,
          url: message.url,
          quality,
          startTime,
          endTime,
          status: 'downloading',
          progress: 0,
          speedMBps: 0,
          detail: 'Starting Rust native host...',
          createdAt: Date.now()
        });

        activeNativeTasks.set(taskId, { url: message.url, quality, startTime, endTime, filename });
        const port = ensureNativePort();
        // Collect YouTube cookies from the open browser (age-gate / login support).
        let cookies = [];
        try {
          const cookieResults = await chrome.cookies.getAll({ url: 'https://www.youtube.com' });
          cookies = cookieResults
            .filter((c) => c.domain && c.domain.includes('youtube.com'))
            .map((c) => ({ name: c.name, value: c.value }));
        } catch (e) { /* cookies not available */ }
        port.postMessage({ type: 'START', taskId, url: message.url, quality, startTime, endTime, cookies });
        sendResponse({ ok: true, taskId });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Native yt-dlp host failed' });
      }
    })();
    return true;
  }

  if (message.type === 'BG_NATIVE_YTDLP_CANCEL') {
    const taskId = message.taskId;
    activeNativeTasks.delete(taskId);
    if (nativePort) {
      try { nativePort.postMessage({ type: 'CANCEL', taskId }); } catch {}
    }
    disconnectNativeIfIdle();
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'OPEN_NATIVE_PATH' && message.filePath) {
    chrome.runtime.sendNativeMessage(
      NATIVE_HOST_NAME,
      { type: 'OPEN_PATH', filePath: message.filePath, showInFolder: Boolean(message.showInFolder) },
      (res) => {
        if (chrome.runtime.lastError) sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        else sendResponse(res || { ok: true });
      }
    );
    return true;
  }

  if (message.type === 'BG_HLS_START') {
    (async () => {
      try {
        await ensureOffscreenDocument();
        const stored = await chrome.storage.local.get({
          preferredHlsQuality: 'best',
          hlsStartTime: '',
          hlsEndTime: ''
        });
        const baseTitle = message.baseTitle || sender.tab?.title || 'video';
        const res = await chrome.runtime.sendMessage({
          target: 'offscreen',
          type: 'OFFSCREEN_START_HLS',
          taskId: message.taskId,
          mode: message.mode || 'hls',
          ext: message.ext || '',
          contentLength: message.contentLength || 0,
          includeCookies: Boolean(message.includeCookies),
          url: message.url,
          candidateUrls: message.candidateUrls || [],
          baseTitle,
          preferredQuality: message.preferredQuality || stored.preferredHlsQuality || 'best',
          startTime: message.startTime !== undefined ? message.startTime : (stored.hlsStartTime || ''),
          endTime: message.endTime !== undefined ? message.endTime : (stored.hlsEndTime || '')
        });
        sendResponse(res || { ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Background HLS start failed' });
      }
    })();
    return true;
  }

  if (message.type === 'BG_HLS_CMD') {
    (async () => {
      try {
        const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
        if (message.action === 'remove') {
          if (existing.length > 0) {
            await chrome.runtime.sendMessage({
              target: 'offscreen',
              type: 'OFFSCREEN_HLS_CMD',
              action: 'remove',
              taskId: message.taskId
            }).catch(() => {});
          }
          await mutateDownloadItems((items) => items.filter((i) => i.id !== message.taskId));
          sendResponse({ ok: true });
          return;
        }
        if (existing.length > 0) {
          const res = await chrome.runtime.sendMessage({
            target: 'offscreen',
            type: 'OFFSCREEN_HLS_CMD',
            action: message.action,
            taskId: message.taskId
          }).catch(() => ({ ok: false }));
          if (res?.ok) {
            sendResponse(res);
            return;
          }
        }
        // If offscreen was closed and user clicked Resume/Retry, restart cleanly from URL
        if (message.action === 'resume' && message.url) {
          await ensureOffscreenDocument();
          const stored = await chrome.storage.local.get({
            preferredHlsQuality: 'best',
            hlsStartTime: '',
            hlsEndTime: ''
          });
          await mutateDownloadItems((items) => items.filter((i) => i.id !== message.taskId));
          const isYtUrl = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(message.url);
          const isRangeUrl = /googlevideo\.com|\/videoplayback/i.test(message.url);
          const res = await chrome.runtime.sendMessage({
            target: 'offscreen',
            type: 'OFFSCREEN_START_HLS',
            mode: isYtUrl ? 'youtube' : (isRangeUrl ? 'range' : 'hls'),
            url: message.url,
            baseTitle: (message.filename || 'video').replace(/\.(mp4|m4a|webm|ts)$/i, ''),
            preferredQuality: stored.preferredHlsQuality || 'best',
            startTime: stored.hlsStartTime || '',
            endTime: stored.hlsEndTime || ''
          });
          sendResponse(res || { ok: true });
          return;
        }
        sendResponse({ ok: false });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message });
      }
    })();
    return true;
  }

  if (message.type === 'OFFSCREEN_SAVE_BLOB') {
    (async () => {
      try {
        cancelOffscreenClose();
        const downloadId = await chrome.downloads.download({
          url: message.blobUrl,
          filename: message.filename || 'video.mp4',
          saveAs: false
        });
        if (downloadId) pendingOffscreenDownloadIds.add(downloadId);
        sendResponse({ ok: true, downloadId });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Save failed' });
      }
    })();
    return true;
  }

  if (message.type === 'OFFSCREEN_IDLE') {
    scheduleOffscreenClose(3000);
    sendResponse({ ok: true });
    return false;
  }

  // Privacy Badger-style 3-site heuristic tracker learner (1 batched check per page load, 0 webRequest overhead)
  if (message.type === 'REPORT_THIRD_PARTY_DOMAINS') {
    (async () => {
      try {
        const firstParty = normalizeHostname(message.firstPartyHost || sender.tab?.url || '');
        const domains = Array.isArray(message.domains) ? message.domains : [];
        if (!firstParty || !domains.length) {
          sendResponse({ ok: true, learned: 0 });
          return;
        }

        const stored = await chrome.storage.local.get({
          enabled: true,
          autoLearnTrackers: true,
          trackerSightings: {},
          learnedTrackerDomains: [],
          trustedTrackerDomains: []
        });
        if (!stored.enabled || stored.autoLearnTrackers === false) {
          sendResponse({ ok: true, learned: 0 });
          return;
        }

        const sightings = { ...(stored.trackerSightings || {}) };
        const learnedSet = new Set(stored.learnedTrackerDomains || []);
        const trustedList = [...SAFE_THIRD_PARTY_DOMAINS, ...(stored.trustedTrackerDomains || [])];

        let newlyLearned = 0;
        let sightingsChanged = false;

        for (const raw of domains.slice(0, 40)) {
          const d = normalizeHostname(raw);
          if (!d || isDomainMatch(d, firstParty) || isDomainMatch(firstParty, d)) continue;
          if (learnedSet.has(d)) continue;
          if (trustedList.some((safe) => isDomainMatch(d, safe))) continue;

          const seenOn = Array.isArray(sightings[d]) ? sightings[d] : [];
          if (!seenOn.includes(firstParty)) {
            seenOn.push(firstParty);
            sightings[d] = seenOn.slice(-5);
            sightingsChanged = true;
          }

          // Seen tracking across 3+ distinct first-party sites -> auto-block as 3rd-party tracker!
          if (sightings[d].length >= 3) {
            learnedSet.add(d);
            delete sightings[d];
            newlyLearned++;
          }
        }

        // Cap trackerSightings size to keep storage lean
        const keys = Object.keys(sightings);
        if (keys.length > 300) {
          for (const oldKey of keys.slice(0, keys.length - 300)) {
            delete sightings[oldKey];
          }
        }

        if (newlyLearned > 0) {
          const learnedTrackerDomains = [...learnedSet].slice(-200);
          await chrome.storage.local.set({ trackerSightings: sightings, learnedTrackerDomains });
          await syncExtensionRules({ learnedTrackerDomains });
        } else if (sightingsChanged) {
          await chrome.storage.local.set({ trackerSightings: sightings });
        }

        sendResponse({ ok: true, learned: newlyLearned });
      } catch {
        sendResponse({ ok: false, learned: 0 });
      }
    })();
    return true;
  }

  if (message.type === 'GET_SENDER_INFO') {
    sendResponse({
      tabId: sender.tab?.id ?? null,
      frameId: sender.frameId ?? 0,
      tabTitle: sender.tab?.title || ''
    });
    return false;
  }

  if (message.type === 'UPSERT_DOWNLOAD' && message.record?.id) {
    (async () => {
      await mutateDownloadItems((items) => {
        const idx = items.findIndex((i) => i.id === message.record.id);
        if (idx >= 0) items[idx] = { ...items[idx], ...message.record };
        else items.unshift(message.record);
        return items;
      });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'REMOVE_DOWNLOAD' && message.taskId) {
    (async () => {
      await mutateDownloadItems((items) => items.filter((i) => i.id !== message.taskId));
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'RELAY_VIDEO_KEY') {
    if (sender.tab?.id) {
      chrome.tabs.sendMessage(sender.tab.id, {
        type: 'VIDEO_KEY_CMD',
        key: message.key,
        code: message.code,
        shiftKey: Boolean(message.shiftKey)
      }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'LOAD_MUXER') {
    (async () => {
      try {
        if (!sender.tab?.id) {
          sendResponse({ ok: false });
          return;
        }
        await chrome.scripting.executeScript({
          target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] },
          files: ['vendor/mux.min.js']
        });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Muxer load failed' });
      }
    })();
    return true;
  }

  if (message.type === 'RESOLVE_DOWNLOAD_ID') {
    (async () => {
      try {
        const targetName = (message.filename || '').toLowerCase();
        let match = null;
        // Poll up to 3 times (250ms each) to handle slow disk/download creation
        for (let attempt = 0; attempt < 3 && !match; attempt++) {
          await new Promise((r) => setTimeout(r, 250));
          const recent = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 6 });
          match = recent.find((d) => targetName && (d.filename || '').toLowerCase().endsWith(targetName)) ||
            recent.find((d) => (d.url || '').startsWith('blob:'));
        }
        if (match && message.taskId) {
          await mutateDownloadItems((items) => {
            const idx = items.findIndex((i) => i.id === message.taskId);
            if (idx >= 0) items[idx] = { ...items[idx], chromeDownloadId: match.id };
            return items;
          });
        }
        sendResponse({ ok: Boolean(match), downloadId: match?.id ?? null });
      } catch {
        sendResponse({ ok: false, downloadId: null });
      }
    })();
    return true;
  }

  if (message.type === 'FETCH_HLS_TEXT') {
    (async () => {
      try {
        const res = await fetch(message.url);
        if (!res.ok) {
          sendResponse({ ok: false, error: `HTTP ${res.status}` });
          return;
        }
        const text = await res.text();
        sendResponse({ ok: true, text, finalUrl: res.url || message.url });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Fetch failed' });
      }
    })();
    return true;
  }

  if (message.type === 'FETCH_HLS_BYTES') {
    (async () => {
      try {
        const headers = {};
        if (message.byteRange) {
          headers.Range = `bytes=${message.byteRange.start}-${message.byteRange.end}`;
        }
        const res = await fetch(message.url, { headers });
        if (!res.ok) {
          sendResponse({ ok: false, error: `HTTP ${res.status}` });
          return;
        }
        const buf = await res.arrayBuffer();
        // Base64 encode for clean MV3 message passing (only used on CORS-blocked CDNs)
        const bytes = new Uint8Array(buf);
        let bin = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
        }
        sendResponse({ ok: true, b64: btoa(bin) });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Segment fetch failed' });
      }
    })();
    return true;
  }

  if (message.type === 'DOWNLOAD_VIDEO') {
    (async () => {
      try {
        const url = message.url;
        if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
          sendResponse({ ok: false, error: 'Unsupported URL' });
          return;
        }
        let filename = message.filename || '';
        if (!filename && sender.tab?.title) {
          const cleanTitle = sender.tab.title
            .replace(/[\\/:*?"<>|]+/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80);
          if (cleanTitle) {
            const extMatch = url.match(/\.(mp4|webm|m4v|mov)(?:[?#]|$)/i);
            filename = `${cleanTitle}.${extMatch ? extMatch[1].toLowerCase() : 'mp4'}`;
          }
        }
        if (!filename) {
          try {
            filename = new URL(url).pathname.split('/').pop() || 'video.mp4';
          } catch {
            filename = 'video.mp4';
          }
        }
        const downloadId = await chrome.downloads.download({
          url,
          filename: filename || undefined,
          saveAs: false
        });
        const item = {
          id: `direct_${downloadId}_${Date.now()}`,
          type: 'direct',
          filename,
          url,
          chromeDownloadId: downloadId,
          status: 'downloading',
          progress: 0,
          speedMBps: 0,
          detail: 'Starting...',
          createdAt: Date.now()
        };
        await mutateDownloadItems((items) => [item, ...items]);
        sendResponse({ ok: true, downloadId, item });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Download failed' });
      }
    })();
    return true;
  }

  return false;
});
