(() => {
  if (globalThis.__SB_HLS_INSTALLED__) return;
  globalThis.__SB_HLS_INSTALLED__ = true;

  const HOSTNAME = location.hostname.toLowerCase().replace(/^www\./, '');
  const LEGIT_PLAYER_CLASS_RE = /\b(ytp-|html5-video-player|vjs-|plyr|jw-|vp-|shaka-|art-|dplayer-|xgplayer|bilibili|bpx-player)/i;
  const SAFE_PLAYER_DOMAINS = [
    'youtube.com', 'youtu.be', 'youtube-nocookie.com', 'vimeo.com', 'twitch.tv',
    'netflix.com', 'disneyplus.com', 'hulu.com', 'primevideo.com', 'dailymotion.com',
    'bilibili.com', 'tiktok.com', 'instagram.com', 'facebook.com', 'x.com', 'twitter.com'
  ];
  const HLS_EXT_RE = /(?:\.m3u8(?:[/?#&]|$)|[?&](?:format|type)=m3u8)/i;
  const DASH_EXT_RE = /\.mpd(?:[/?#&]|$)/i;

  const SB = (globalThis.__SB__ = globalThis.__SB__ || {});
  SB.HOSTNAME = HOSTNAME;
  SB.LEGIT_PLAYER_CLASS_RE = LEGIT_PLAYER_CLASS_RE;
  SB.SAFE_PLAYER_DOMAINS = SAFE_PLAYER_DOMAINS;
  SB.STYLE_ID = 'sb-cosmetic-style';
  SB.TOAST_HOST_ID = 'sb-toast-host';

  SB.isDomainMatch = function isDomainMatch(host, domain) {
    if (!host || !domain) return false;
    const h = host.toLowerCase();
    const d = domain.toLowerCase();
    return h === d || h.endsWith('.' + d);
  };

  SB.formatDuration = function formatDuration(seconds) {
    const total = Math.max(0, Math.round(seconds || 0));
    if (total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  };

  SB.parseTimeToSeconds = function parseTimeToSeconds(input) {
    if (input === null || input === undefined) return null;
    const str = String(input).trim();
    if (!str) return null;
    if (/^\d+(?:\.\d+)?$/.test(str)) {
      const n = parseFloat(str);
      return Number.isFinite(n) && n >= 0 ? n : null;
    }
    const parts = str.split(':').map((p) => p.trim());
    if (parts.length < 2 || parts.length > 3) return null;
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (nums.length === 2) return nums[0] * 60 + nums[1];
    return nums[0] * 3600 + nums[1] * 60 + nums[2];
  };

  const detectedMedia = {
    direct: [],
    hls: [],
    audio: [], // [{ url, ext }]
    blobFiles: new Set()
  };
  let lastMediaHref = location.href;
  function resetDetectedMediaIfNavigated() {
    if (location.href !== lastMediaHref) {
      lastMediaHref = location.href;
      detectedMedia.direct.length = 0;
      detectedMedia.hls.length = 0;
      detectedMedia.audio.length = 0;
    }
  }
  const hlsTasks = new Map();
  const activeRecorders = new Map();
  let cachedSenderInfo = null;

  async function getSenderInfo() {
    try {
      cachedSenderInfo = await chrome.runtime.sendMessage({ type: 'GET_SENDER_INFO' });
    } catch {
      if (!cachedSenderInfo) cachedSenderInfo = { tabId: null, frameId: 0, tabTitle: '' };
    }
    return cachedSenderInfo;
  }

  async function upsertDownloadRecord(record) {
    try {
      await chrome.runtime.sendMessage({ type: 'UPSERT_DOWNLOAD', record });
    } catch {}
  }

  async function removeDownloadRecord(taskId) {
    try {
      await chrome.runtime.sendMessage({ type: 'REMOVE_DOWNLOAD', taskId });
    } catch {}
  }

  function getSettings() {
    return SB.settings || {};
  }

  function getVideoElementSources(video) {
    const out = [];
    if (video.currentSrc) out.push({ url: video.currentSrc, type: '' });
    const attrSrc = video.getAttribute('src');
    if (attrSrc) out.push({ url: attrSrc, type: '' });
    for (const s of video.querySelectorAll('source[src]')) {
      out.push({ url: s.src || s.getAttribute('src'), type: (s.getAttribute('type') || '').toLowerCase() });
    }
    return out;
  }

  function getDirectVideoUrl(video) {
    for (const { url: raw, type } of getVideoElementSources(video)) {
      if (!raw || raw.startsWith('blob:') || raw.startsWith('mediastream:')) continue;
      if (type.includes('mpegurl') || type.includes('dash')) continue;
      try {
        const resolved = new URL(raw, location.href).href;
        if (HLS_EXT_RE.test(resolved) || DASH_EXT_RE.test(resolved)) continue;
        if (resolved.startsWith('http://') || resolved.startsWith('https://')) return resolved;
      } catch {}
    }
    return '';
  }

  function getHlsUrlsFromVideo(video) {
    const urls = [];
    for (const { url: raw, type } of getVideoElementSources(video)) {
      if (!raw || raw.startsWith('blob:') || raw.startsWith('mediastream:')) continue;
      try {
        const resolved = new URL(raw, location.href).href;
        if ((type.includes('mpegurl') || HLS_EXT_RE.test(resolved)) &&
            (resolved.startsWith('http://') || resolved.startsWith('https://'))) {
          urls.push(resolved);
        }
      } catch {}
    }
    return urls;
  }

  function triggerBlobDownload(blobOrUrl, filename) {
    const isUrl = typeof blobOrUrl === 'string';
    const url = isUrl ? blobOrUrl : URL.createObjectURL(blobOrUrl);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      if (!isUrl) URL.revokeObjectURL(url);
    }, 1500);
  }

  function cleanTitleForFilename(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 80)
      .trim();
  }

  function safeFilename(ext, suffix = '', videoEl = null) {
    const genericTitleRe = /^(player|video|video player|embed|iframe|stream|watch|untitled)$/i;
    const candidates = [
      videoEl?.getAttribute?.('title'),
      videoEl?.getAttribute?.('aria-label'),
      cachedSenderInfo?.tabTitle,
      document.title,
      HOSTNAME
    ];
    let base = '';
    for (const c of candidates) {
      const cleaned = cleanTitleForFilename(c);
      if (cleaned && cleaned.length >= 2 && !genericTitleRe.test(cleaned)) {
        base = cleaned;
        break;
      }
    }
    if (!base) base = 'video';
    return suffix ? `${base} [${suffix}].${ext}` : `${base}.${ext}`;
  }

  function parseHexIv(hexStr) {
    const clean = hexStr.replace(/^0x/i, '').padStart(32, '0');
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
    }
    return out;
  }

  function sequenceToIv(seq) {
    const out = new Uint8Array(16);
    let n = seq;
    for (let i = 15; i >= 8 && n > 0; i--) {
      out[i] = n & 0xff;
      n = Math.floor(n / 256);
    }
    return out;
  }

  function base64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  async function fetchTextSmart(url, abortSignal) {
    for (const cred of ['same-origin', 'omit', 'include']) {
      try {
        const res = await fetch(url, { credentials: cred, signal: abortSignal });
        if (res.ok) return { text: await res.text(), finalUrl: res.url || url };
      } catch {
        if (abortSignal.aborted) throw new Error('Cancelled');
      }
    }
    const swRes = await chrome.runtime.sendMessage({ type: 'FETCH_HLS_TEXT', url });
    if (swRes && swRes.ok) return { text: swRes.text, finalUrl: swRes.finalUrl || url };
    throw new Error(swRes?.error || 'Playlist fetch failed');
  }

  async function fetchArrayBufferWithRetry(url, abortSignal, retries = 2, byteRange = null) {
    const headers = {};
    if (byteRange) headers.Range = `bytes=${byteRange.start}-${byteRange.end}`;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (abortSignal.aborted) throw new Error('Cancelled');
      for (const cred of ['omit', 'same-origin', 'include']) {
        try {
          const res = await fetch(url, { credentials: cred, signal: abortSignal, headers });
          if (res.ok) return await res.arrayBuffer();
        } catch {
          if (abortSignal.aborted) throw new Error('Cancelled');
        }
      }
      try {
        const swRes = await chrome.runtime.sendMessage({ type: 'FETCH_HLS_BYTES', url, byteRange });
        if (swRes && swRes.ok && swRes.b64) return base64ToArrayBuffer(swRes.b64);
      } catch {}
      if (attempt === retries) throw new Error('Segment fetch failed');
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }

  function formatRangeTag(startSec, endSec) {
    const fmt = (sec) => {
      const t = Math.max(0, Math.round(sec));
      const h = Math.floor(t / 3600);
      const m = Math.floor((t % 3600) / 60);
      const s = String(t % 60).padStart(2, '0');
      return h > 0 ? `${h}h${String(m).padStart(2, '0')}m${s}s` : `${m}m${s}s`;
    };
    if (startSec !== null && endSec !== null) return `${fmt(startSec)}-${fmt(endSec)}`;
    if (startSec !== null) return `from-${fmt(startSec)}`;
    if (endSec !== null) return `0m00s-${fmt(endSec)}`;
    return '';
  }

  function pickHlsVariant(variants, preferredQuality) {
    if (!variants.length) return null;
    const sorted = [...variants].sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    if (!preferredQuality || preferredQuality === 'best') return sorted[0];
    const targetH = parseInt(preferredQuality, 10);
    if (Number.isNaN(targetH)) return sorted[0];
    return sorted.find((v) => v.height > 0 && v.height <= targetH) || sorted[sorted.length - 1];
  }

  async function parseHlsPlaylistUrl(m3u8Url, abortSignal, qualityOverride = null) {
    let { text, finalUrl: playlistUrl } = await fetchTextSmart(m3u8Url, abortSignal);
    let qualityLabel = '';
    let height = 0;
    let bandwidth = 0;
    let fromMaster = false;

    if (text.includes('#EXT-X-STREAM-INF')) {
      fromMaster = true;
      const lines = text.split(/\r?\n/);
      const variants = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
          const bwMatch = lines[i].match(/BANDWIDTH=(\d+)/i);
          const resMatch = lines[i].match(/RESOLUTION=(\d+)x(\d+)/i);
          const nextLine = (lines[i + 1] || '').trim();
          if (nextLine && !nextLine.startsWith('#')) {
            variants.push({
              uri: nextLine,
              bandwidth: bwMatch ? parseInt(bwMatch[1], 10) : 0,
              height: resMatch ? parseInt(resMatch[2], 10) : 0
            });
          }
        }
      }
      const chosen = pickHlsVariant(variants, qualityOverride || getSettings().preferredHlsQuality);
      if (!chosen) throw new Error('No HLS variant found');
      height = chosen.height || 0;
      bandwidth = chosen.bandwidth || 0;
      if (height > 0) qualityLabel = `${height}p`;
      const variantUrl = new URL(chosen.uri, playlistUrl).href;
      const variantRes = await fetchTextSmart(variantUrl, abortSignal);
      playlistUrl = variantRes.finalUrl;
      text = variantRes.text;
    } else {
      const urlRes = playlistUrl.match(/(?:^|[^\d])(2160|1440|1080|720|480|360|240)p?(?:[^\d]|$)/i);
      if (urlRes) {
        height = parseInt(urlRes[1], 10) || 0;
        if (height > 0) qualityLabel = `${height}p`;
      }
    }

    const lines = text.split(/\r?\n/);
    const segments = [];
    let mediaSeq = 0;
    let segIndex = 0;
    let totalDuration = 0;
    let lastExtinf = 0;
    let isFmp4 = false;
    let currentKeyUrl = '';
    let currentIv = null;
    let pendingByteRange = null;
    let lastByteRangeEnd = 0;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        mediaSeq = parseInt(line.split(':')[1], 10) || 0;
        continue;
      }
      if (line.startsWith('#EXTINF:')) {
        const dur = parseFloat(line.slice(8));
        if (!Number.isNaN(dur) && dur > 0) {
          lastExtinf = dur;
          totalDuration += dur;
        }
        continue;
      }
      if (line.startsWith('#EXT-X-BYTERANGE:')) {
        const brMatch = line.slice(17).match(/^(\d+)(?:@(\d+))?/);
        if (brMatch) {
          const len = parseInt(brMatch[1], 10);
          const start = brMatch[2] !== undefined ? parseInt(brMatch[2], 10) : lastByteRangeEnd;
          const end = start + len - 1;
          pendingByteRange = { start, end };
          lastByteRangeEnd = end + 1;
        }
        continue;
      }
      if (line.startsWith('#EXT-X-KEY:')) {
        const methodMatch = line.match(/METHOD=([^,\s]+)/i);
        const method = (methodMatch ? methodMatch[1] : 'NONE').toUpperCase();
        if (method === 'NONE') {
          currentKeyUrl = '';
          currentIv = null;
        } else if (method === 'AES-128') {
          const uriMatch = line.match(/URI="([^"]+)"/i);
          if (!uriMatch) throw new Error('Missing AES-128 key URI');
          currentKeyUrl = new URL(uriMatch[1], playlistUrl).href;
          const ivMatch = line.match(/IV=0x([0-9a-fA-F]+)/i);
          currentIv = ivMatch ? parseHexIv(ivMatch[1]) : null;
        } else {
          throw new Error(`Unsupported encryption: ${method}`);
        }
        continue;
      }
      if (line.startsWith('#EXT-X-MAP:')) {
        const uriMatch = line.match(/URI="([^"]+)"/i);
        if (uriMatch) {
          let mapRange = null;
          const brMap = line.match(/BYTERANGE="(\d+)(?:@(\d+))?"/i);
          if (brMap) {
            const len = parseInt(brMap[1], 10);
            const start = brMap[2] !== undefined ? parseInt(brMap[2], 10) : 0;
            mapRange = { start, end: start + len - 1 };
          }
          segments.push({
            url: new URL(uriMatch[1], playlistUrl).href,
            keyUrl: '',
            iv: null,
            isInit: true,
            byteRange: mapRange
          });
          isFmp4 = true;
        }
        continue;
      }
      if (line.startsWith('#')) continue;
      const segUrl = new URL(line, playlistUrl).href;
      if (/\.(m4s|mp4)(\?|#|$)/i.test(segUrl)) isFmp4 = true;
      const segDur = lastExtinf > 0 ? lastExtinf : 4;
      const segStart = Math.max(0, totalDuration - lastExtinf);
      segments.push({
        url: segUrl,
        keyUrl: currentKeyUrl,
        iv: currentIv || sequenceToIv(mediaSeq + segIndex),
        isInit: false,
        byteRange: pendingByteRange,
        startTime: segStart,
        endTime: segStart + segDur,
        duration: segDur
      });
      lastExtinf = 0;
      pendingByteRange = null;
      segIndex++;
    }

    if (!segments.length) throw new Error('No HLS segments');
    return { playlistUrl, segments, isFmp4, totalDuration, qualityLabel, height, bandwidth, fromMaster };
  }

  function isBetterPlaylistCandidate(p, best) {
    if (!best) return true;
    if (p.totalDuration > best.totalDuration + 5) return true;
    if (best.totalDuration > p.totalDuration + 5) return false;
    if (p.fromMaster !== best.fromMaster) return p.fromMaster;
    if (p.height !== best.height) return p.height > best.height;
    if (p.bandwidth !== best.bandwidth) return p.bandwidth > best.bandwidth;
    return p.segments.length > best.segments.length;
  }

  function findMp4Box(bytes, fourcc, start = 0, end = bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = start;
    while (pos + 8 <= end) {
      let size = view.getUint32(pos);
      const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      if (size === 0) size = end - pos;
      if (size < 8 || pos + size > end) break;
      if (type === fourcc) return { offset: pos, size };
      pos += size;
    }
    return null;
  }

  function patchInitSegmentDurations(initBytes, totalDurationSec) {
    if (!initBytes || !totalDurationSec || totalDurationSec <= 0) return { videoTrackId: 1, videoTimescale: 90000 };
    const view = new DataView(initBytes.buffer, initBytes.byteOffset, initBytes.byteLength);
    const moov = findMp4Box(initBytes, 'moov');
    if (!moov) return { videoTrackId: 1, videoTimescale: 90000 };

    const moovStart = moov.offset + 8;
    const moovEnd = moov.offset + moov.size;
    let movieTimescale = 90000;
    let videoTrackId = 1;
    let videoTimescale = 90000;

    const mvhd = findMp4Box(initBytes, 'mvhd', moovStart, moovEnd);
    if (mvhd) {
      const ver = initBytes[mvhd.offset + 8];
      if (ver === 0 && mvhd.size >= 28) {
        movieTimescale = view.getUint32(mvhd.offset + 20) || 90000;
        view.setUint32(mvhd.offset + 24, Math.min(0xffffffff, Math.round(totalDurationSec * movieTimescale)));
      } else if (ver === 1 && mvhd.size >= 40) {
        movieTimescale = view.getUint32(mvhd.offset + 28) || 90000;
        view.setBigUint64(mvhd.offset + 32, BigInt(Math.round(totalDurationSec * movieTimescale)));
      }
    }

    let pos = moovStart;
    while (pos + 8 <= moovEnd) {
      let size = view.getUint32(pos);
      const type = String.fromCharCode(initBytes[pos + 4], initBytes[pos + 5], initBytes[pos + 6], initBytes[pos + 7]);
      if (size < 8 || pos + size > moovEnd) break;
      if (type === 'trak') {
        const tStart = pos + 8;
        const tEnd = pos + size;
        let trackId = 1;
        const tkhd = findMp4Box(initBytes, 'tkhd', tStart, tEnd);
        if (tkhd) {
          const ver = initBytes[tkhd.offset + 8];
          if (ver === 0 && tkhd.size >= 32) {
            trackId = view.getUint32(tkhd.offset + 20);
            view.setUint32(tkhd.offset + 28, Math.min(0xffffffff, Math.round(totalDurationSec * movieTimescale)));
          } else if (ver === 1 && tkhd.size >= 44) {
            trackId = view.getUint32(tkhd.offset + 28);
            view.setBigUint64(tkhd.offset + 36, BigInt(Math.round(totalDurationSec * movieTimescale)));
          }
        }
        const mdia = findMp4Box(initBytes, 'mdia', tStart, tEnd);
        if (mdia) {
          const mStart = mdia.offset + 8;
          const mEnd = mdia.offset + mdia.size;
          let mdTimescale = 90000;
          const mdhd = findMp4Box(initBytes, 'mdhd', mStart, mEnd);
          if (mdhd) {
            const ver = initBytes[mdhd.offset + 8];
            if (ver === 0 && mdhd.size >= 28) {
              mdTimescale = view.getUint32(mdhd.offset + 20) || 90000;
              view.setUint32(mdhd.offset + 24, Math.min(0xffffffff, Math.round(totalDurationSec * mdTimescale)));
            } else if (ver === 1 && mdhd.size >= 40) {
              mdTimescale = view.getUint32(mdhd.offset + 28) || 90000;
              view.setBigUint64(mdhd.offset + 32, BigInt(Math.round(totalDurationSec * mdTimescale)));
            }
          }
          const hdlr = findMp4Box(initBytes, 'hdlr', mStart, mEnd);
          if (hdlr && hdlr.size >= 20) {
            const handlerType = String.fromCharCode(
              initBytes[hdlr.offset + 16], initBytes[hdlr.offset + 17],
              initBytes[hdlr.offset + 18], initBytes[hdlr.offset + 19]
            );
            if (handlerType === 'vide') {
              videoTrackId = trackId;
              videoTimescale = mdTimescale;
            }
          }
        }
      }
      pos += size;
    }

    const mvex = findMp4Box(initBytes, 'mvex', moovStart, moovEnd);
    if (mvex) {
      const mehd = findMp4Box(initBytes, 'mehd', mvex.offset + 8, mvex.offset + mvex.size);
      if (mehd) {
        const ver = initBytes[mehd.offset + 8];
        if (ver === 0 && mehd.size >= 16) {
          view.setUint32(mehd.offset + 12, Math.min(0xffffffff, Math.round(totalDurationSec * movieTimescale)));
        } else if (ver === 1 && mehd.size >= 20) {
          view.setBigUint64(mehd.offset + 12, BigInt(Math.round(totalDurationSec * movieTimescale)));
        }
      }
    }

    return { videoTrackId, videoTimescale };
  }

  function rebaseFragmentDecodeTimes(bufBytes, baseTimeByTrack, videoTrackId) {
    const view = new DataView(bufBytes.buffer, bufBytes.byteOffset, bufBytes.byteLength);
    let topPos = 0;
    let firstVideoRelTime = null;

    while (topPos + 8 <= bufBytes.length) {
      let topSize = view.getUint32(topPos);
      const topType = String.fromCharCode(
        bufBytes[topPos + 4], bufBytes[topPos + 5], bufBytes[topPos + 6], bufBytes[topPos + 7]
      );
      if (topSize === 0) topSize = bufBytes.length - topPos;
      if (topSize < 8 || topPos + topSize > bufBytes.length) break;

      if (topType === 'moof') {
        const moofEnd = topPos + topSize;
        let pos = topPos + 8;
        while (pos + 8 <= moofEnd) {
          let size = view.getUint32(pos);
          const type = String.fromCharCode(bufBytes[pos + 4], bufBytes[pos + 5], bufBytes[pos + 6], bufBytes[pos + 7]);
          if (size < 8 || pos + size > moofEnd) break;
          if (type === 'traf') {
            const tStart = pos + 8;
            const tEnd = pos + size;
            const tfhd = findMp4Box(bufBytes, 'tfhd', tStart, tEnd);
            const tfdt = findMp4Box(bufBytes, 'tfdt', tStart, tEnd);
            if (tfhd && tfhd.size >= 16 && tfdt) {
              const trackId = view.getUint32(tfhd.offset + 12);
              const ver = bufBytes[tfdt.offset + 8];
              let rawTime = null;
              if (ver === 0 && tfdt.size >= 16) rawTime = BigInt(view.getUint32(tfdt.offset + 12));
              else if (ver === 1 && tfdt.size >= 20) rawTime = view.getBigUint64(tfdt.offset + 12);
              if (rawTime !== null) {
                if (!baseTimeByTrack.has(trackId)) baseTimeByTrack.set(trackId, rawTime);
                const base = baseTimeByTrack.get(trackId);
                const rel = rawTime >= base ? rawTime - base : 0n;
                if (ver === 0 && tfdt.size >= 16) {
                  view.setUint32(tfdt.offset + 12, Number(rel > 0xffffffffn ? 0xffffffffn : rel));
                } else if (ver === 1 && tfdt.size >= 20) {
                  view.setBigUint64(tfdt.offset + 12, rel);
                }
                if (firstVideoRelTime === null && (trackId === videoTrackId || !videoTrackId)) {
                  firstVideoRelTime = rel;
                }
              }
            }
          }
          pos += size;
        }
      }
      topPos += topSize;
    }
    return firstVideoRelTime;
  }

  function buildMfraBox(entries, trackId) {
    const entrySize = 19;
    const tfraSize = 24 + entries.length * entrySize;
    const mfroSize = 16;
    const mfraSize = 8 + tfraSize + mfroSize;
    const out = new Uint8Array(mfraSize);
    const view = new DataView(out.buffer);
    let p = 0;

    view.setUint32(p, mfraSize); p += 4;
    out.set([0x6d, 0x66, 0x72, 0x61], p); p += 4; // mfra

    view.setUint32(p, tfraSize); p += 4;
    out.set([0x74, 0x66, 0x72, 0x61], p); p += 4; // tfra
    out[p++] = 1; out[p++] = 0; out[p++] = 0; out[p++] = 0;
    view.setUint32(p, trackId); p += 4;
    view.setUint32(p, 0); p += 4;
    view.setUint32(p, entries.length); p += 4;

    for (const e of entries) {
      view.setBigUint64(p, e.time); p += 8;
      view.setBigUint64(p, BigInt(e.offset)); p += 8;
      out[p++] = 1; out[p++] = 1; out[p++] = 1;
    }

    view.setUint32(p, mfroSize); p += 4;
    out.set([0x6d, 0x66, 0x72, 0x6f], p); p += 4; // mfro
    view.setUint32(p, 0); p += 4;
    view.setUint32(p, mfraSize);
    return out;
  }

  function assembleSeekableFmp4(rawBuffers, totalDurationSec = 0) {
    const chunks = [];
    const seekEntries = [];
    const baseTimeByTrack = new Map();
    let offset = 0;
    let videoTrackId = 1;
    let patchedInit = false;

    for (const buf of rawBuffers) {
      if (!buf || !buf.byteLength) continue;
      const bytes = new Uint8Array(buf.slice(0));
      if (!patchedInit && findMp4Box(bytes, 'moov')) {
        const meta = patchInitSegmentDurations(bytes, totalDurationSec);
        videoTrackId = meta.videoTrackId;
        patchedInit = true;
      } else {
        const rel = rebaseFragmentDecodeTimes(bytes, baseTimeByTrack, videoTrackId);
        if (rel !== null) seekEntries.push({ time: rel, offset });
      }
      chunks.push(bytes);
      offset += bytes.byteLength;
    }
    if (seekEntries.length > 0) chunks.push(buildMfraBox(seekEntries, videoTrackId));
    return new Blob(chunks, { type: 'video/mp4' });
  }

  async function remuxTsBuffersToMp4(tsBuffers, totalDurationSec = 0) {
    if (!globalThis.muxjs?.mp4?.Transmuxer) {
      const res = await chrome.runtime.sendMessage({ type: 'LOAD_MUXER' });
      if (!res || !res.ok || !globalThis.muxjs?.mp4?.Transmuxer) return null;
    }

    const transmuxer = new globalThis.muxjs.mp4.Transmuxer({
      keepOriginalTimestamps: false,
      remux: true
    });
    if (typeof transmuxer.setBaseMediaDecodeTime === 'function') {
      transmuxer.setBaseMediaDecodeTime(0);
    }

    const mp4Chunks = [];
    const seekEntries = [];
    const baseTimeByTrack = new Map();
    let currentByteOffset = 0;
    let wroteInit = false;
    let videoTrackId = 1;
    let videoTimescale = 90000;
    let fragCount = 0;

    transmuxer.on('data', (segment) => {
      if (!wroteInit && segment.initSegment?.byteLength > 0) {
        const initCopy = new Uint8Array(segment.initSegment);
        const meta = patchInitSegmentDurations(initCopy, totalDurationSec);
        videoTrackId = meta.videoTrackId;
        videoTimescale = meta.videoTimescale;
        mp4Chunks.push(initCopy);
        currentByteOffset += initCopy.byteLength;
        wroteInit = true;
      }
      if (segment.data?.byteLength > 0) {
        const dataCopy = new Uint8Array(segment.data);
        const relTime = rebaseFragmentDecodeTimes(dataCopy, baseTimeByTrack, videoTrackId);
        if (relTime !== null) {
          seekEntries.push({ time: relTime, offset: currentByteOffset });
        } else {
          const estTime = BigInt(Math.round((fragCount * (totalDurationSec / Math.max(1, tsBuffers.length))) * videoTimescale));
          seekEntries.push({ time: estTime, offset: currentByteOffset });
        }
        mp4Chunks.push(dataCopy);
        currentByteOffset += dataCopy.byteLength;
        fragCount++;
      }
    });

    const YIELD_EVERY = 25;
    for (let i = 0; i < tsBuffers.length; i++) {
      const buf = tsBuffers[i];
      if (!buf || !buf.byteLength) continue;
      transmuxer.push(new Uint8Array(buf));
      if ((i + 1) % YIELD_EVERY === 0) await new Promise((r) => setTimeout(r, 0));
    }
    transmuxer.flush();

    if (!wroteInit || mp4Chunks.length === 0) return null;
    if (seekEntries.length > 0) mp4Chunks.push(buildMfraBox(seekEntries, videoTrackId));
    return new Blob(mp4Chunks, { type: 'video/mp4' });
  }

  async function prepareHlsTask(task, abortSignal) {
    if (task.segments?.length) return;

    const candidateUrls = [...new Set([task.url, ...(task.candidateUrls || [])].filter(Boolean))];
    let best = null;
    let lastErr = null;
    const results = await Promise.allSettled(candidateUrls.map((u) => parseHlsPlaylistUrl(u, abortSignal)));
    for (const r of results) {
      if (r.status === 'fulfilled') {
        if (isBetterPlaylistCandidate(r.value, best)) best = r.value;
      } else {
        lastErr = r.reason;
      }
    }
    if (!best) throw (lastErr || new Error('No valid HLS playlist'));

    const st = getSettings();
    const startSec = SB.parseTimeToSeconds(task.startTime ?? st.hlsStartTime);
    const endSec = SB.parseTimeToSeconds(task.endTime ?? st.hlsEndTime);
    let selectedSegments = best.segments;
    let selectedDuration = best.totalDuration;
    let rangeTag = '';

    if (startSec !== null || endSec !== null) {
      const validEnd = (endSec !== null && startSec !== null && endSec <= startSec) ? null : endSec;
      const filtered = best.segments.filter((seg) => {
        if (seg.isInit) return true;
        if (startSec !== null && seg.endTime <= startSec) return false;
        if (validEnd !== null && seg.startTime >= validEnd) return false;
        return true;
      });
      if (filtered.some((s) => !s.isInit)) {
        selectedSegments = filtered;
        selectedDuration = filtered.reduce((acc, s) => acc + (s.isInit ? 0 : (s.duration || 0)), 0);
        rangeTag = formatRangeTag(startSec, validEnd);
      }
    }

    const keyCache = new Map();
    const uniqueKeyUrls = [...new Set(selectedSegments.map((s) => s.keyUrl).filter(Boolean))];
    for (const kUrl of uniqueKeyUrls) {
      const keyBuf = await fetchArrayBufferWithRetry(kUrl, abortSignal, 2);
      const cryptoKey = await crypto.subtle.importKey('raw', keyBuf, { name: 'AES-CBC' }, false, ['decrypt']);
      keyCache.set(kUrl, cryptoKey);
    }

    const suffixParts = [best.qualityLabel, rangeTag].filter(Boolean);
    task.url = best.playlistUrl;
    task.segments = selectedSegments;
    task.buffers = new Array(selectedSegments.length);
    task.keyCache = keyCache;
    task.isFmp4 = best.isFmp4;
    task.totalDuration = selectedDuration;
    task.qualityLabel = suffixParts.join(' ');
    task.filename = safeFilename('mp4', task.qualityLabel, task.videoEl || null);
  }

  async function runHlsTask(task) {
    if (task.status === 'downloading') return;
    task.status = 'downloading';
    task.abortController = new AbortController();
    const signal = task.abortController.signal;

    const sender = await getSenderInfo();
    task.tabId = sender.tabId;
    task.frameId = sender.frameId;
    task.filename = safeFilename('mp4', task.qualityLabel || '', task.videoEl || null);

    const syncMeta = (force = false) => {
      const now = Date.now();
      if (!force && now - (task.lastSyncAt || 0) < 400) return;
      task.lastSyncAt = now;
      const durStr = task.totalDuration ? ` · ${SB.formatDuration(task.totalDuration)}` : '';
      const qStr = task.qualityLabel ? ` · ${task.qualityLabel}` : '';
      upsertDownloadRecord({
        id: task.id,
        type: 'hls',
        filename: task.filename,
        url: task.url,
        tabId: task.tabId,
        frameId: task.frameId,
        status: task.status,
        progress: task.progress,
        speedMBps: Number((task.speedMBps || 0).toFixed(1)),
        detail: task.status === 'error'
          ? (task.error || 'Error')
          : (task.segments ? `${task.completed}/${task.segments.length} segs${qStr}${durStr}` : 'Scanning playlists...'),
        createdAt: task.createdAt
      });
    };

    syncMeta(true);

    try {
      await prepareHlsTask(task, signal);

      const CONCURRENCY = 10;
      const startedAt = performance.now();
      let sessionBytes = 0;
      let cursor = 0;

      const worker = async () => {
        while (cursor < task.segments.length) {
          if (signal.aborted) throw new Error('Paused');
          const idx = cursor++;
          if (task.buffers[idx]) continue;
          const seg = task.segments[idx];
          let buf = await fetchArrayBufferWithRetry(seg.url, signal, 2, seg.byteRange || null);
          if (seg.keyUrl && !seg.isInit) {
            const cryptoKey = task.keyCache.get(seg.keyUrl);
            buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: seg.iv }, cryptoKey, buf);
          }
          task.buffers[idx] = buf;
          sessionBytes += buf.byteLength;
          task.completed++;
          const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
          task.speedMBps = (sessionBytes / (1024 * 1024)) / elapsedSec;
          task.progress = Math.max(0, Math.min(100, Math.round((task.completed / Math.max(1, task.segments.length)) * 100)));
          if (task.onProgress) task.onProgress(task.progress, task.speedMBps);
          syncMeta(false);
        }
      };

      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, task.segments.length) }, worker));

      let finalBlob = null;
      if (task.isFmp4) {
        finalBlob = assembleSeekableFmp4(task.buffers, task.totalDuration || 0);
        task.filename = safeFilename('mp4', task.qualityLabel, task.videoEl || null);
      } else {
        try {
          if (task.onProgress) task.onProgress(99, 0);
          finalBlob = await remuxTsBuffersToMp4(task.buffers, task.totalDuration || 0);
        } catch {
          finalBlob = null;
        }
        if (finalBlob) {
          task.filename = safeFilename('mp4', task.qualityLabel, task.videoEl || null);
        } else {
          finalBlob = new Blob(task.buffers, { type: 'video/mp2t' });
          task.filename = safeFilename('ts', task.qualityLabel, task.videoEl || null);
        }
      }

      triggerBlobDownload(finalBlob, task.filename);
      chrome.runtime.sendMessage({ type: 'RESOLVE_DOWNLOAD_ID', taskId: task.id, filename: task.filename }).catch(() => {});

      task.status = 'completed';
      task.progress = 100;
      task.speedMBps = 0;
      task.buffers = null;
      task.abortController = null;
      syncMeta(true);
      if (task.onDone) task.onDone();
    } catch (err) {
      task.abortController = null;
      task.speedMBps = 0;
      if (task.removed) return;
      if (signal.aborted || task.status === 'paused') {
        task.status = 'paused';
        syncMeta(true);
        if (task.onPause) task.onPause();
        return;
      }
      task.status = 'error';
      task.error = err?.message || 'Failed';
      syncMeta(true);
      if (task.onError) task.onError(err);
      throw err;
    }
  }

  function startNewHlsTask(hlsUrl, hooks = {}) {
    const task = {
      id: `hls_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      url: hlsUrl,
      filename: safeFilename('mp4', '', hooks.videoEl || null),
      segments: null,
      buffers: null,
      keyCache: null,
      isFmp4: false,
      completed: 0,
      progress: 0,
      speedMBps: 0,
      status: 'idle',
      abortController: null,
      removed: false,
      createdAt: Date.now(),
      ...hooks
    };
    hlsTasks.set(task.id, task);
    return { task, promise: runHlsTask(task) };
  }

  function pauseHlsTask(taskId) {
    const task = hlsTasks.get(taskId);
    if (!task) return false;
    if (task.abortController) {
      task.status = 'paused';
      task.abortController.abort();
    }
    return true;
  }

  function resumeHlsTask(taskId) {
    const task = hlsTasks.get(taskId);
    if (!task || task.status === 'downloading' || task.status === 'completed') return false;
    runHlsTask(task).catch(() => {});
    return true;
  }

  async function removeHlsTask(taskId) {
    const task = hlsTasks.get(taskId);
    if (task) {
      task.removed = true;
      if (task.abortController) task.abortController.abort();
      task.buffers = null;
      hlsTasks.delete(taskId);
    }
    await removeDownloadRecord(taskId);
    return true;
  }

  function startVideoRecorder(video, dlBtn, flashMsg, audioOnly = false) {
    if (typeof video.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      flashMsg('Stream capture unsupported');
      return null;
    }
    let rawStream;
    try {
      rawStream = video.captureStream();
    } catch {
      flashMsg('DRM protected stream');
      return null;
    }
    if (!rawStream || !rawStream.getTracks().length) {
      flashMsg('Play video first to record');
      return null;
    }

    let stream = rawStream;
    if (audioOnly) {
      const audioTracks = rawStream.getAudioTracks();
      if (!audioTracks.length) {
        try { for (const t of rawStream.getTracks()) t.stop(); } catch {}
        flashMsg('No audio track detected');
        return null;
      }
      // Stop unused video tracks immediately so we only record audio
      for (const vt of rawStream.getVideoTracks()) {
        try { vt.stop(); } catch {}
      }
      stream = new MediaStream(audioTracks);
    }

    const mimeCandidates = audioOnly
      ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
      : ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const chunks = [];
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const recId = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const suffix = audioOnly ? 'Audio' : '';
    let filename = safeFilename('webm', suffix, video);
    const startedAt = Date.now();
    let cancelled = false;

    const syncRecMeta = async (status, detail, progress = 50) => {
      const sender = await getSenderInfo();
      filename = safeFilename('webm', suffix, video);
      await upsertDownloadRecord({
        id: recId,
        type: 'record',
        filename,
        url: location.href,
        tabId: sender.tabId,
        frameId: sender.frameId,
        status,
        progress,
        speedMBps: 0,
        detail,
        createdAt: startedAt
      });
    };

    activeRecorders.set(recId, {
      recorder,
      cancel: () => {
        cancelled = true;
        if (recorder.state !== 'inactive') recorder.stop();
      }
    });

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onstop = () => {
      clearInterval(timer);
      activeRecorders.delete(recId);
      // Release captured MediaStream tracks to prevent hardware/memory leaks
      try {
        for (const track of stream.getTracks()) track.stop();
      } catch {}
      dlBtn.textContent = 'Download';
      if (cancelled) {
        chunks.length = 0;
        removeDownloadRecord(recId);
        return;
      }
      if (chunks.length) {
        const blob = new Blob(chunks, { type: mimeType || (audioOnly ? 'audio/webm' : 'video/webm') });
        chunks.length = 0;
        triggerBlobDownload(blob, filename);
        syncRecMeta('completed', `${(blob.size / (1024 * 1024)).toFixed(1)} MB saved`, 100);
        chrome.runtime.sendMessage({ type: 'RESOLVE_DOWNLOAD_ID', taskId: recId, filename }).catch(() => {});
        flashMsg(audioOnly ? 'Saved audio (.webm)' : 'Saved recording (.webm)');
      } else {
        syncRecMeta('error', 'No frames captured', 0);
        flashMsg('No video frames captured');
      }
    };

    const timer = setInterval(() => {
      // Auto-stop if video was removed during SPA navigation (prevents orphaned interval & memory leak)
      if (!video.isConnected) {
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      const sec = Math.floor((Date.now() - startedAt) / 1000);
      const label = SB.formatDuration(sec) || '0:00';
      dlBtn.textContent = `Stop (${label})`;
      syncRecMeta('downloading', `Recording ${label}`, 50);
    }, 1000);

    recorder.start(1000);
    dlBtn.textContent = 'Stop (0:00)';
    const recNote = audioOnly ? 'Audio Live Rec 0:00 (real-time)' : 'Recording 0:00';
    syncRecMeta('downloading', recNote, 10);
    flashMsg(audioOnly
      ? 'Stream encrypted — live audio recording (click Stop to save)'
      : 'Recording stream — click Stop to save');
    return recorder;
  }

  async function handleHlsCommand(message) {
    if (message.action === 'stop_record') {
      const rec = activeRecorders.get(message.taskId);
      if (rec && rec.recorder.state !== 'inactive') rec.recorder.stop();
      return { ok: Boolean(rec) };
    }
    if (message.action === 'cancel_record') {
      const rec = activeRecorders.get(message.taskId);
      if (rec) rec.cancel();
      await removeDownloadRecord(message.taskId);
      return { ok: true };
    }
    if (message.action === 'pause') return { ok: pauseHlsTask(message.taskId) };
    if (message.action === 'resume') {
      let ok = resumeHlsTask(message.taskId);
      if (!ok && message.url) {
        await removeDownloadRecord(message.taskId);
        startNewHlsTask(message.url);
        ok = true;
      }
      return { ok };
    }
    if (message.action === 'remove') {
      await removeHlsTask(message.taskId);
      return { ok: true };
    }
    if (message.action === 'start_url' && message.url) {
      startNewHlsTask(message.url);
      return { ok: true };
    }
    return { ok: false };
  }

  window.addEventListener('shieldblock:media-detected', (e) => {
    resetDetectedMediaIfNavigated();
    const d = e.detail;
    if (!d || !d.url) return;
    if (d.kind === 'blob-file') {
      detectedMedia.blobFiles.add(d.url);
    } else if (d.kind === 'hls') {
      if (!detectedMedia.hls.includes(d.url)) {
        detectedMedia.hls.push(d.url);
        if (detectedMedia.hls.length > 10) detectedMedia.hls.shift();
      }
    } else if (d.kind === 'audio-m4a' || d.kind === 'audio-webm') {
      const ext = d.kind === 'audio-m4a' ? 'm4a' : 'webm';
      if (!detectedMedia.audio.some((a) => a.url === d.url)) {
        detectedMedia.audio.push({ url: d.url, ext });
        if (detectedMedia.audio.length > 12) detectedMedia.audio.shift();
      }
    } else if (d.kind === 'direct') {
      if (!detectedMedia.direct.includes(d.url)) {
        detectedMedia.direct.push(d.url);
        if (detectedMedia.direct.length > 10) detectedMedia.direct.shift();
      }
    }
  });

  SB.hls = {
    detectedMedia,
    hlsTasks,
    getSenderInfo,
    upsertDownloadRecord,
    getDirectVideoUrl,
    getHlsUrlsFromVideo,
    triggerBlobDownload,
    safeFilename,
    fetchArrayBufferWithRetry,
    parseHlsPlaylistUrl,
    assembleSeekableFmp4,
    remuxTsBuffersToMp4,
    startNewHlsTask,
    pauseHlsTask,
    resumeHlsTask,
    removeHlsTask,
    startVideoRecorder,
    handleHlsCommand
  };
})();
