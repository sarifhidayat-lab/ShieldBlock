(() => {
  // Offscreen Document HLS 10x Multi-Segment Downloader + Lossless Seekable MP4 Remuxer.
  // Survives closing/navigating away from video tabs, bypasses CORS via host_permissions,
  // and keeps MP4 remuxing completely off the webpage's main thread.
  // Uses ONLY chrome.runtime messaging + Web APIs (MV3 Offscreen compliant).

  const tasks = new Map(); // taskId -> task state

  function formatDuration(seconds) {
    const total = Math.max(0, Math.round(seconds || 0));
    if (total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  function parseTimeToSeconds(input) {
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

  function cleanBaseTitle(raw) {
    return String(raw || 'video')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 80)
      .trim() || 'video';
  }

  function buildFilename(baseTitle, ext, suffix = '') {
    let base = cleanBaseTitle(baseTitle);
    if (suffix) {
      const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      base = base.replace(new RegExp(`\\s*\\[${escaped}\\]$`, 'i'), '').trim() || 'video';
    }
    return suffix ? `${base} [${suffix}].${ext}` : `${base}.${ext}`;
  }

  function parseHexIv(hexStr) {
    const clean = hexStr.replace(/^0x/i, '').padStart(32, '0');
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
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

  async function fetchText(url, signal) {
    const opts = { signal };
    if (/googlevideo\.com/i.test(url)) {
      opts.credentials = 'omit';
      opts.referrerPolicy = 'no-referrer';
    }
    const res = await fetch(url, opts);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { text: await res.text(), finalUrl: res.url || url };
  }

  async function fetchBytesWithRetry(url, signal, retries = 2, byteRange = null, omitCreds = false, includeCookies = false) {
    const headers = {};
    if (byteRange) headers.Range = `bytes=${byteRange.start}-${byteRange.end}`;
    const opts = { signal, headers };
    if (includeCookies) {
      opts.credentials = 'include';
    } else if (omitCreds) {
      opts.credentials = 'omit';
      opts.referrerPolicy = 'no-referrer';
    }
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal.aborted) throw new Error('Paused');
      try {
        const res = await fetch(url, opts);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.arrayBuffer();
      } catch (err) {
        if (signal.aborted || attempt === retries) throw err;
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
  }

  function pickHlsVariant(variants, preferredQuality) {
    if (!variants.length) return null;
    const sorted = [...variants].sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    if (!preferredQuality || preferredQuality === 'best') return sorted[0];
    const targetH = parseInt(preferredQuality, 10);
    if (Number.isNaN(targetH)) return sorted[0];
    return sorted.find((v) => v.height > 0 && v.height <= targetH) || sorted[sorted.length - 1];
  }

  async function parseHlsPlaylist(m3u8Url, signal, preferredQuality) {
    let { text, finalUrl: playlistUrl } = await fetchText(m3u8Url, signal);
    const isAudioM4a = preferredQuality === 'audio-m4a';
    let qualityLabel = isAudioM4a ? 'Audio' : '';
    let height = 0;
    let bandwidth = 0;
    let fromMaster = false;

    if (text.includes('#EXT-X-STREAM-INF')) {
      fromMaster = true;
      const lines = text.split(/\r?\n/);

      // If user requested Audio (.m4a) and master exposes dedicated AUDIO renditions,
      // prefer highest quality (e.g. YouTube itag 234 = 128k AAC over 233 = 48k, or last DEFAULT=YES)
      let audioRenditionUri = '';
      if (isAudioM4a) {
        const audioCandidates = [];
        for (const rawLine of lines) {
          if (!rawLine.startsWith('#EXT-X-MEDIA:')) continue;
          if (!/TYPE=AUDIO/i.test(rawLine)) continue;
          const uriMatch = rawLine.match(/URI="([^"]+)"/i);
          if (!uriMatch) continue;
          const isHigh = /GROUP-ID="234"|\/itag\/234\b/i.test(rawLine);
          const isDef = /DEFAULT=YES/i.test(rawLine);
          const isOrig = /original/i.test(rawLine) || /acont=original/i.test(rawLine);
          const isDubOrDesc = /auto-dubbed|descriptive|acont=dubbed|acont=descriptive/i.test(rawLine);
          const score = (isOrig ? 40 : 0) + (isDubOrDesc ? -20 : 0) + (isDef ? 10 : 0) + (isHigh ? 5 : 0);
          audioCandidates.push({ uri: uriMatch[1], score });
        }
        if (audioCandidates.length) {
          audioCandidates.sort((a, b) => b.score - a.score);
          audioRenditionUri = audioCandidates[audioCandidates.length - 1].score === audioCandidates[0].score
            ? audioCandidates[audioCandidates.length - 1].uri
            : audioCandidates[0].uri;
        }
      }

      if (audioRenditionUri) {
        const audioRes = await fetchText(new URL(audioRenditionUri, playlistUrl).href, signal);
        playlistUrl = audioRes.finalUrl;
        text = audioRes.text;
        qualityLabel = 'Audio';
      } else {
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
        const chosen = pickHlsVariant(variants, isAudioM4a ? 'best' : preferredQuality);
        if (!chosen) throw new Error('No HLS variant found');
        height = chosen.height || 0;
        bandwidth = chosen.bandwidth || 0;
        if (!isAudioM4a && height > 0) qualityLabel = `${height}p`;
        const variantRes = await fetchText(new URL(chosen.uri, playlistUrl).href, signal);
        playlistUrl = variantRes.finalUrl;
        text = variantRes.text;
      }
    } else if (!isAudioM4a) {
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
        const br = line.slice(17).match(/^(\d+)(?:@(\d+))?/);
        if (br) {
          const len = parseInt(br[1], 10);
          const start = br[2] !== undefined ? parseInt(br[2], 10) : lastByteRangeEnd;
          pendingByteRange = { start, end: start + len - 1 };
          lastByteRangeEnd = start + len;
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
          segments.push({ url: new URL(uriMatch[1], playlistUrl).href, keyUrl: '', iv: null, isInit: true, byteRange: mapRange });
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

  function isBetterCandidate(p, best) {
    if (!best) return true;
    if (p.totalDuration > best.totalDuration + 5) return true;
    if (best.totalDuration > p.totalDuration + 5) return false;
    if (p.fromMaster !== best.fromMaster) return p.fromMaster;
    if (p.height !== best.height) return p.height > best.height;
    if (p.bandwidth !== best.bandwidth) return p.bandwidth > best.bandwidth;
    return p.segments.length > best.segments.length;
  }

  // --- MP4 Duration Patching, Timestamp Rebasing & Seek Index (mfra) ---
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

  function patchInitSegmentDurations(initBytes, totalDurationSec, preferAudioTrack = false) {
    if (!initBytes || !totalDurationSec || totalDurationSec <= 0) return { videoTrackId: 1, videoTimescale: 90000 };
    const view = new DataView(initBytes.buffer, initBytes.byteOffset, initBytes.byteLength);
    const moov = findMp4Box(initBytes, 'moov');
    if (!moov) return { videoTrackId: 1, videoTimescale: 90000 };

    const moovStart = moov.offset + 8;
    const moovEnd = moov.offset + moov.size;
    let movieTimescale = 90000;
    let videoTrackId = 0;
    let videoTimescale = 90000;
    let audioTrackId = 0;
    let audioTimescale = 48000;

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
            } else if (handlerType === 'soun') {
              audioTrackId = trackId;
              audioTimescale = mdTimescale;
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

    if (preferAudioTrack && audioTrackId) {
      return { videoTrackId: audioTrackId, videoTimescale: audioTimescale };
    }
    if (videoTrackId) return { videoTrackId, videoTimescale };
    if (audioTrackId) return { videoTrackId: audioTrackId, videoTimescale: audioTimescale };
    return { videoTrackId: 1, videoTimescale: 90000 };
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
    out.set([0x6d, 0x66, 0x72, 0x61], p); p += 4;
    view.setUint32(p, tfraSize); p += 4;
    out.set([0x74, 0x66, 0x72, 0x61], p); p += 4;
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
    out.set([0x6d, 0x66, 0x72, 0x6f], p); p += 4;
    view.setUint32(p, 0); p += 4;
    view.setUint32(p, mfraSize);
    return out;
  }

  function assembleSeekableFmp4(rawBuffers, totalDurationSec = 0, audioOnly = false) {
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
        const meta = patchInitSegmentDurations(bytes, totalDurationSec, audioOnly);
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
    return new Blob(chunks, { type: audioOnly ? 'audio/mp4' : 'video/mp4' });
  }

  async function remuxTsToMp4(tsBuffers, totalDurationSec = 0, audioOnly = false) {
    if (!globalThis.muxjs?.mp4?.Transmuxer) return null;
    const transmuxer = new globalThis.muxjs.mp4.Transmuxer({
      keepOriginalTimestamps: false,
      remux: !audioOnly
    });
    if (typeof transmuxer.setBaseMediaDecodeTime === 'function') transmuxer.setBaseMediaDecodeTime(0);

    const mp4Chunks = [];
    const seekEntries = [];
    const baseTimeByTrack = new Map();
    let currentByteOffset = 0;
    let wroteInit = false;
    let videoTrackId = 1;
    let videoTimescale = 90000;
    let fragCount = 0;

    transmuxer.on('data', (segment) => {
      if (audioOnly && segment.type !== 'audio') return;
      if (!wroteInit && segment.initSegment?.byteLength > 0) {
        const initCopy = new Uint8Array(segment.initSegment);
        const meta = patchInitSegmentDurations(initCopy, totalDurationSec, audioOnly);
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

    for (let i = 0; i < tsBuffers.length; i++) {
      const buf = tsBuffers[i];
      if (!buf || !buf.byteLength) continue;
      transmuxer.push(new Uint8Array(buf));
      if ((i + 1) % 25 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    transmuxer.flush();

    if (!wroteInit || mp4Chunks.length === 0) return null;
    if (seekEntries.length > 0) mp4Chunks.push(buildMfraBox(seekEntries, videoTrackId));
    return new Blob(mp4Chunks, { type: audioOnly ? 'audio/mp4' : 'video/mp4' });
  }

  function syncTaskMeta(task, force = false) {
    const now = Date.now();
    if (!force && now - (task.lastSyncAt || 0) < 400) return;
    task.lastSyncAt = now;
    const durStr = task.totalDuration ? ` · ${formatDuration(task.totalDuration)}` : '';
    const qStr = task.qualityLabel ? ` · ${task.qualityLabel}` : '';
    chrome.runtime.sendMessage({
      type: 'UPSERT_DOWNLOAD',
      record: {
        id: task.id,
        type: 'hls',
        bgOffscreen: true,
        filename: task.filename,
        url: task.url,
        status: task.status,
        progress: task.progress,
        speedMBps: Number((task.speedMBps || 0).toFixed(1)),
        detail: task.status === 'error'
          ? (task.error || 'Error')
          : (task.segments ? `${task.completed}/${task.segments.length} segs${qStr}${durStr}` : 'Scanning playlists...'),
        createdAt: task.createdAt
      }
    }).catch(() => {});
  }

  function notifyIdleIfDone() {
    const hasOpen = [...tasks.values()].some((t) => t.status === 'downloading' || t.status === 'paused');
    if (!hasOpen) {
      chrome.runtime.sendMessage({ type: 'OFFSCREEN_IDLE' }).catch(() => {});
    }
  }

  function extractYouTubeVideoId(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.hostname === 'youtu.be') return u.pathname.replace(/^\/+/, '').split('/')[0] || '';
      const v = u.searchParams.get('v');
      if (v) return v;
      const m = u.pathname.match(/\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
      return m ? m[1] : '';
    } catch {
      return '';
    }
  }

  async function resolveYouTubeInnerTube(rawUrl, preferredQuality, signal) {
    const videoId = extractYouTubeVideoId(rawUrl);
    if (!videoId) throw new Error('Invalid YouTube video ID');

    const clients = [
      {
        name: 'ANDROID_VR',
        clientId: '28',
        clientVer: '1.60.19',
        context: {
          client: {
            clientName: 'ANDROID_VR',
            clientVersion: '1.60.19',
            deviceMake: 'Oculus',
            deviceModel: 'Quest 3',
            osName: 'Android',
            osVersion: '12L',
            androidSdkVersion: 32,
            hl: 'en',
            gl: 'US'
          }
        }
      },
      {
        name: 'IOS',
        clientId: '5',
        clientVer: '20.10.4',
        context: {
          client: {
            clientName: 'IOS',
            clientVersion: '20.10.4',
            deviceMake: 'Apple',
            deviceModel: 'iPhone16,2',
            osName: 'iPhone',
            osVersion: '18.3.2.22D82',
            hl: 'en',
            gl: 'US'
          }
        }
      },
      {
        name: 'TV_EMBEDDED',
        clientId: '85',
        clientVer: '2.0',
        context: {
          client: {
            clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
            clientVersion: '2.0',
            hl: 'en',
            gl: 'US'
          },
          thirdParty: { embedUrl: 'https://www.youtube.com/' }
        }
      }
    ];

    const wantAudio = preferredQuality === 'audio-m4a';
    const targetH = /^\d{3,4}$/.test(preferredQuality || '') ? parseInt(preferredQuality, 10) : 9999;

    let lastReason = '';
    for (const c of clients) {
      if (signal.aborted) throw new Error('Paused');
      try {
        const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false&sb=1', {
          method: 'POST',
          credentials: 'omit',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'X-YouTube-Client-Name': c.clientId,
            'X-YouTube-Client-Version': c.clientVer
          },
          body: JSON.stringify({
            videoId,
            context: c.context,
            contentCheckOk: true,
            racyCheckOk: true
          })
        });
        if (!res.ok) {
          lastReason = `${c.name} HTTP ${res.status}`;
          continue;
        }
        const data = await res.json();
        const sd = data?.streamingData;
        if (!sd) {
          lastReason = `${c.name}: ${data?.playabilityStatus?.status || 'no streamingData'}`;
          continue;
        }

        const title = data?.videoDetails?.title || '';
        const adaptive = Array.isArray(sd.adaptiveFormats) ? sd.adaptiveFormats : [];
        const progressive = Array.isArray(sd.formats) ? sd.formats : [];

        if (wantAudio) {
          const rankAudioTrack = (f) => {
            const xtags = String(f.xtags || '');
            const acont = (xtags.match(/(?:^|:)acont=([^:]+)/) || [])[1] || '';
            const track = f.audioTrack || null;
            const idSuffix = track && typeof track.id === 'string' && track.id.includes('.')
              ? track.id.split('.').pop()
              : '';
            const display = String(track?.displayName || '').toLowerCase();
            const isDef = Boolean(track?.audioIsDefault);
            if (acont === 'original' || idSuffix === '4' || display.includes('original')) return isDef ? 41 : 40;
            if (acont === 'descriptive' || idSuffix === '2' || display.includes('descriptive')) return 5;
            if (acont === 'dubbed-auto' || idSuffix === '10' || display.includes('auto-dubbed')) return isDef ? 11 : 10;
            if (acont === 'dubbed' || acont === 'secondary' || idSuffix === '3') return isDef ? 20 : 15;
            if (!track && !acont) return 30;
            return isDef ? 35 : 20;
          };
          const audioDirect = adaptive
            .filter((f) => f && typeof f.url === 'string' && typeof f.mimeType === 'string' && f.mimeType.startsWith('audio/'))
            .sort((a, b) => (rankAudioTrack(b) - rankAudioTrack(a)) || ((b.bitrate || 0) - (a.bitrate || 0)));
          const m4a = audioDirect.find((f) => f.mimeType.includes('audio/mp4'));
          const webm = audioDirect.find((f) => f.mimeType.includes('audio/webm'));
          if (m4a) return { mode: 'range', url: m4a.url, ext: 'm4a', title, contentLength: parseInt(m4a.contentLength || '0', 10) || 0 };
          if (webm) return { mode: 'range', url: webm.url, ext: 'webm', title, contentLength: parseInt(webm.contentLength || '0', 10) || 0 };
        }

        // If client returned an HLS manifest (e.g. iOS), use our 10x HLS pipeline (supports 1080p + Clip + .m4a!)
        if (typeof sd.hlsManifestUrl === 'string' && sd.hlsManifestUrl.startsWith('http')) {
          return { mode: 'hls', url: sd.hlsManifestUrl, ext: wantAudio ? 'm4a' : 'mp4', title };
        }

        if (!wantAudio) {
          const mp4Prog = progressive
            .filter((f) => f && typeof f.url === 'string' && typeof f.mimeType === 'string' && f.mimeType.includes('video/mp4'))
            .sort((a, b) => (b.height || 0) - (a.height || 0));
          const pick = mp4Prog.find((f) => (f.height || 0) <= targetH) || mp4Prog[0];
          if (pick) return { mode: 'range', url: pick.url, ext: 'mp4', title, contentLength: parseInt(pick.contentLength || '0', 10) || 0 };
        }
      } catch (err) {
        if (signal.aborted) throw err;
      }
    }

    throw new Error(lastReason ? `YouTube resolve failed (${lastReason})` : 'YouTube stream protected');
  }

  async function downloadFullStream(task, signal, mime, omitCreds, includeCookies = false) {
    const opts = { signal };
    if (includeCookies) {
      opts.credentials = 'include';
    } else if (omitCreds) {
      opts.credentials = 'omit';
      opts.referrerPolicy = 'no-referrer';
    }
    const res = await fetch(task.url, opts);
    if (!res.ok) {
      if (res.status === 403 && omitCreds) {
        throw new Error('YouTube stream protected (PO-Token HTTP 403)');
      }
      throw new Error(`Stream HTTP ${res.status}`);
    }
    const total = parseInt(res.headers.get('content-length') || '0', 10) || task.contentLength || 0;
    const startedAt = performance.now();
    const parts = [];
    let received = 0;

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      while (true) {
        if (signal.aborted) {
          try { reader.cancel(); } catch {}
          throw new Error('Paused');
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength) {
          parts.push(value);
          received += value.byteLength;
          const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
          task.speedMBps = (received / (1024 * 1024)) / elapsed;
          task.progress = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 50;
          task.completed = task.segments ? Math.max(1, Math.round((task.progress / 100) * task.segments.length)) : 1;
          syncTaskMeta(task, false);
        }
      }
      return new Blob(parts, { type: mime });
    }

    const ab = await res.arrayBuffer();
    return new Blob([ab], { type: mime });
  }

  async function runRangeAudioTask(task, signal) {
    const ext = task.ext || 'm4a';
    const mime = ext === 'm4a' ? 'audio/mp4' : (ext === 'mp4' ? 'video/mp4' : 'audio/webm');
    const isYtVideoPlayback = (() => {
      try {
        const u = new URL(task.url);
        return u.hostname.includes('googlevideo.com') || u.pathname.includes('/videoplayback');
      } catch {
        return false;
      }
    })();

    if (!task.segments?.length) {
      let totalBytes = task.contentLength || 0;
      if (!totalBytes) {
        try {
          const u = new URL(task.url);
          const clen = parseInt(u.searchParams.get('clen') || '0', 10);
          if (clen > 0) totalBytes = clen;
        } catch {}
      }

      if (!totalBytes) {
        try {
          const headRes = await fetch(task.url, { method: 'HEAD', credentials: 'omit', signal });
          const len = parseInt(headRes.headers.get('content-length') || '0', 10);
          if (headRes.ok && len > 0) totalBytes = len;
        } catch {}
      }

      const CHUNK_SIZE = isYtVideoPlayback ? (1024 * 1024) : (512 * 1024); // 1 MB for YouTube (avoids CDN 403 burst), 512 KB otherwise
      const chunks = [];
      if (totalBytes > CHUNK_SIZE) {
        for (let start = 0; start < totalBytes; start += CHUNK_SIZE) {
          const end = Math.min(totalBytes - 1, start + CHUNK_SIZE - 1);
          chunks.push({ start, end });
        }
      } else {
        chunks.push({ start: 0, end: -1 });
      }

      task.segments = chunks;
      task.buffers = new Array(chunks.length);
      const isVideoRange = ext === 'mp4';
      const parTag = isYtVideoPlayback ? '4x' : '10x';
      task.qualityLabel = isVideoRange ? `MP4 (${parTag})` : (ext === 'm4a' ? `Audio .m4a (${parTag})` : `Audio .webm (${parTag})`);
      task.filename = buildFilename(task.baseTitle, ext, isVideoRange ? '' : 'Audio');
      syncTaskMeta(task, true);
    }

    const CONCURRENCY = isYtVideoPlayback ? 4 : 10;
    const startedAt = performance.now();
    let sessionBytes = 0;
    let cursor = 0;

    const worker = async () => {
      while (cursor < task.segments.length) {
        if (signal.aborted) throw new Error('Paused');
        const idx = cursor++;
        if (task.buffers[idx]) continue;
        const seg = task.segments[idx];
        let buf;
        if (seg.end < 0) {
          buf = await fetchBytesWithRetry(task.url, signal, 2, null, isYtVideoPlayback, Boolean(task.includeCookies));
        } else if (isYtVideoPlayback) {
          const chunkUrl = new URL(task.url);
          chunkUrl.searchParams.set('range', `${seg.start}-${seg.end}`);
          try {
            buf = await fetchBytesWithRetry(chunkUrl.href, signal, 2, null, true, Boolean(task.includeCookies));
          } catch (err) {
            throw new Error(`Range #${idx}: ${err?.message || 'Failed'}`);
          }
        } else {
          buf = await fetchBytesWithRetry(task.url, signal, 2, { start: seg.start, end: seg.end });
        }
        task.buffers[idx] = buf;
        sessionBytes += buf.byteLength;
        task.completed++;
        const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
        task.speedMBps = (sessionBytes / (1024 * 1024)) / elapsedSec;
        task.progress = Math.max(0, Math.min(100, Math.round((task.completed / Math.max(1, task.segments.length)) * 100)));
        syncTaskMeta(task, false);
      }
    };

    let finalBlob = null;
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, task.segments.length) }, worker));
      finalBlob = new Blob(task.buffers, { type: mime });
    } catch (err) {
      // If YouTube/CDN rejects chunked &range= with HTTP 403, seamlessly fall back to single full-file stream!
      if (!signal.aborted && /HTTP 403/i.test(String(err?.message || ''))) {
        task.buffers = null;
        task.qualityLabel = ext === 'm4a' ? 'Audio .m4a (Direct)' : `Direct .${ext}`;
        task.progress = 0;
        syncTaskMeta(task, true);
        finalBlob = await downloadFullStream(task, signal, mime, isYtVideoPlayback, Boolean(task.includeCookies));
      } else {
        throw err;
      }
    }

    const blobUrl = URL.createObjectURL(finalBlob);
    const saveRes = await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_SAVE_BLOB',
      taskId: task.id,
      blobUrl,
      filename: task.filename
    });
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);

    task.status = 'completed';
    task.progress = 100;
    task.speedMBps = 0;
    task.buffers = null;
    task.abortController = null;
    syncTaskMeta(task, true);
    if (saveRes?.downloadId) {
      chrome.runtime.sendMessage({
        type: 'UPSERT_DOWNLOAD',
        record: { id: task.id, chromeDownloadId: saveRes.downloadId, status: 'completed', progress: 100 }
      }).catch(() => {});
    }
    tasks.delete(task.id);
    notifyIdleIfDone();
  }

  async function runTask(task) {
    if (task.status === 'downloading') return;
    task.status = 'downloading';
    task.abortController = new AbortController();
    const signal = task.abortController.signal;
    syncTaskMeta(task, true);

    try {
      if (task.mode === 'youtube') {
        task.qualityLabel = 'Resolving YouTube...';
        syncTaskMeta(task, true);
        const resolved = await resolveYouTubeInnerTube(task.url, task.preferredQuality, signal);
        if (resolved.title) task.baseTitle = resolved.title;
        if (resolved.contentLength) task.contentLength = resolved.contentLength;
        task.url = resolved.url;
        task.ext = resolved.ext;
        task.mode = resolved.mode;
        task.candidateUrls = resolved.mode === 'hls' ? [resolved.url] : [];
      }
      if (task.mode === 'range') {
        await runRangeAudioTask(task, signal);
        return;
      }
      if (!task.segments?.length) {
        const candidates = [...new Set([task.url, ...(task.candidateUrls || [])].filter(Boolean))];
        let best = null;
        let lastErr = null;
        const results = await Promise.allSettled(
          candidates.map((u) => parseHlsPlaylist(u, signal, task.preferredQuality))
        );
        for (const r of results) {
          if (r.status === 'fulfilled') {
            if (isBetterCandidate(r.value, best)) best = r.value;
          } else {
            lastErr = r.reason;
          }
        }
        if (!best) throw (lastErr || new Error('No valid HLS playlist'));

        const startSec = parseTimeToSeconds(task.startTime);
        const endSec = parseTimeToSeconds(task.endTime);
        let selected = best.segments;
        let selectedDur = best.totalDuration;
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
            selected = filtered;
            selectedDur = filtered.reduce((acc, s) => acc + (s.isInit ? 0 : (s.duration || 0)), 0);
            rangeTag = formatRangeTag(startSec, validEnd);
          }
        }

        const keyCache = new Map();
        for (const kUrl of [...new Set(selected.map((s) => s.keyUrl).filter(Boolean))]) {
          const keyBuf = await fetchBytesWithRetry(kUrl, signal, 2);
          keyCache.set(kUrl, await crypto.subtle.importKey('raw', keyBuf, { name: 'AES-CBC' }, false, ['decrypt']));
        }

        const isAudioM4a = task.preferredQuality === 'audio-m4a';
        const suffix = [best.qualityLabel || (isAudioM4a ? 'Audio' : ''), rangeTag].filter(Boolean).join(' ');
        task.url = best.playlistUrl;
        task.segments = selected;
        task.buffers = new Array(selected.length);
        task.keyCache = keyCache;
        task.isFmp4 = best.isFmp4;
        task.totalDuration = selectedDur;
        task.qualityLabel = suffix;
        task.filename = buildFilename(task.baseTitle, isAudioM4a ? 'm4a' : 'mp4', suffix);
        syncTaskMeta(task, true);
      }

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
          let buf;
          try {
            buf = await fetchBytesWithRetry(seg.url, signal, 2, seg.byteRange || null, /googlevideo\.com/i.test(seg.url));
          } catch (err) {
            throw new Error(`HLS seg #${idx}: ${err?.message || 'Failed'}`);
          }
          if (seg.keyUrl && !seg.isInit) {
            buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: seg.iv }, task.keyCache.get(seg.keyUrl), buf);
          }
          task.buffers[idx] = buf;
          sessionBytes += buf.byteLength;
          task.completed++;
          const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
          task.speedMBps = (sessionBytes / (1024 * 1024)) / elapsedSec;
          task.progress = Math.max(0, Math.min(100, Math.round((task.completed / Math.max(1, task.segments.length)) * 100)));
          syncTaskMeta(task, false);
        }
      };

      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, task.segments.length) }, worker));

      const isAudioM4a = task.preferredQuality === 'audio-m4a';
      let finalBlob = null;
      if (task.isFmp4) {
        finalBlob = assembleSeekableFmp4(task.buffers, task.totalDuration || 0, isAudioM4a);
        task.filename = buildFilename(task.baseTitle, isAudioM4a ? 'm4a' : 'mp4', task.qualityLabel);
      } else {
        try {
          finalBlob = await remuxTsToMp4(task.buffers, task.totalDuration || 0, isAudioM4a);
        } catch {
          finalBlob = null;
        }
        if (finalBlob) {
          task.filename = buildFilename(task.baseTitle, isAudioM4a ? 'm4a' : 'mp4', task.qualityLabel);
        } else {
          finalBlob = new Blob(task.buffers, { type: 'video/mp2t' });
          task.filename = buildFilename(task.baseTitle, 'ts', task.qualityLabel);
        }
      }

      const blobUrl = URL.createObjectURL(finalBlob);
      const saveRes = await chrome.runtime.sendMessage({
        type: 'OFFSCREEN_SAVE_BLOB',
        taskId: task.id,
        blobUrl,
        filename: task.filename
      });
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);

      task.status = 'completed';
      task.progress = 100;
      task.speedMBps = 0;
      task.buffers = null;
      task.abortController = null;
      syncTaskMeta(task, true);
      if (saveRes?.downloadId) {
        chrome.runtime.sendMessage({
          type: 'UPSERT_DOWNLOAD',
          record: { id: task.id, chromeDownloadId: saveRes.downloadId, status: 'completed', progress: 100 }
        }).catch(() => {});
      }
      tasks.delete(task.id);
      notifyIdleIfDone();
    } catch (err) {
      task.abortController = null;
      task.speedMBps = 0;
      if (task.removed) {
        notifyIdleIfDone();
        return;
      }
      if (signal.aborted || task.status === 'paused') {
        task.status = 'paused';
        syncTaskMeta(task, true);
        return;
      }
      task.status = 'error';
      task.error = err?.message || 'Failed';
      task.buffers = null; // Free partial segment memory on error
      task.keyCache = null;
      syncTaskMeta(task, true);
      tasks.delete(task.id);
      notifyIdleIfDone();
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== 'offscreen') return false;

    if (message.type === 'OFFSCREEN_START_HLS') {
      const prefQual = message.preferredQuality || 'best';
      const ext = message.ext || (prefQual === 'audio-m4a' ? 'm4a' : 'mp4');
      const task = {
        id: message.taskId || `hls_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        mode: message.mode || 'hls',
        ext,
        contentLength: message.contentLength || 0,
        includeCookies: Boolean(message.includeCookies),
        url: message.url,
        candidateUrls: message.candidateUrls || [],
        baseTitle: message.baseTitle || 'video',
        filename: buildFilename(message.baseTitle || 'video', ext),
        preferredQuality: prefQual,
        startTime: message.startTime || '',
        endTime: message.endTime || '',
        segments: null,
        buffers: null,
        keyCache: null,
        isFmp4: false,
        totalDuration: 0,
        qualityLabel: '',
        completed: 0,
        progress: 0,
        speedMBps: 0,
        status: 'idle',
        abortController: null,
        removed: false,
        createdAt: Date.now()
      };
      tasks.set(task.id, task);
      runTask(task);
      sendResponse({ ok: true, taskId: task.id });
      return false;
    }

    if (message.type === 'OFFSCREEN_HLS_CMD') {
      const task = tasks.get(message.taskId);
      if (message.action === 'pause') {
        if (task && task.abortController) {
          task.status = 'paused';
          task.abortController.abort();
        }
        sendResponse({ ok: Boolean(task) });
        return false;
      }
      if (message.action === 'resume') {
        if (task && task.status !== 'downloading' && task.status !== 'completed') {
          runTask(task);
          sendResponse({ ok: true });
          return false;
        }
        sendResponse({ ok: false });
        return false;
      }
      if (message.action === 'remove') {
        if (task) {
          task.removed = true;
          if (task.abortController) task.abortController.abort();
          task.buffers = null;
          tasks.delete(message.taskId);
        }
        notifyIdleIfDone();
        sendResponse({ ok: true });
        return false;
      }
    }

    return false;
  });
})();
