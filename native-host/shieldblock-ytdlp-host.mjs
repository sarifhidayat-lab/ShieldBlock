#!/usr/bin/env node
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Chrome Native Messaging Bridge for ShieldBlock -> portable yt-dlp
// Speaks 4-byte LE uint32 length-prefixed UTF-8 JSON over stdin/stdout.
// NEVER write plain logs to stdout!

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORTABLE_YTDLP = path.join(__dirname, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

function findYtDlpBin() {
  if (fs.existsSync(PORTABLE_YTDLP)) return PORTABLE_YTDLP;
  if (process.platform === 'win32') {
    const roots = [
      path.join(process.env.LOCALAPPDATA || '', 'Python'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python'),
      path.join(process.env.APPDATA || '', 'Python')
    ].filter(Boolean);
    for (const root of roots) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root)) {
          const cand = path.join(root, entry, 'Scripts', 'yt-dlp.exe');
          if (fs.existsSync(cand)) return cand;
        }
      } catch {}
    }
  } else {
    // Chrome on macOS/Linux often inherits a minimal PATH without Homebrew or ~/.local/bin
    const unixCandidates = [
      path.join(os.homedir(), '.local', 'bin', 'yt-dlp'),
      '/opt/homebrew/bin/yt-dlp',
      '/usr/local/bin/yt-dlp',
      '/usr/bin/yt-dlp'
    ];
    for (const cand of unixCandidates) {
      if (fs.existsSync(cand)) return cand;
    }
  }
  return 'yt-dlp';
}

const getYtDlpBin = () => findYtDlpBin();

const activeProcs = new Map(); // taskId -> ChildProcess
const DOWNLOADS_DIR = path.join(os.homedir(), 'Downloads');

function sendMessage(obj) {
  try {
    const payload = Buffer.from(JSON.stringify(obj), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    process.stdout.write(Buffer.concat([header, payload]));
  } catch {}
}

function isValidHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseSpeedToMBps(valStr, unitStr) {
  const n = parseFloat(valStr);
  if (!Number.isFinite(n)) return 0;
  const u = (unitStr || '').toLowerCase();
  if (u.startsWith('g')) return Number((n * 1024).toFixed(1));
  if (u.startsWith('m')) return Number(n.toFixed(1));
  if (u.startsWith('k')) return Number((n / 1024).toFixed(2));
  return 0;
}

function buildYtDlpArgs({ url, quality, startTime, endTime, outputDir }) {
  const q = quality || 'best';
  const isAudio = q === 'audio-m4a';
  const outDir = outputDir && path.isAbsolute(outputDir) ? outputDir : DOWNLOADS_DIR;
  const args = [
    '--newline',
    '--no-playlist',
    '--concurrent-fragments', '10',
    '--no-part',
    '--print', 'after_move:filepath'
  ];

  if (isAudio) {
    args.push('-f', 'bestaudio[ext=m4a]/bestaudio');
  } else if (/^\d{3,4}$/.test(q)) {
    args.push(
      '-f', `bestvideo[height<=${q}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${q}][ext=mp4]/best[height<=${q}]`,
      '--merge-output-format', 'mp4'
    );
  } else {
    args.push(
      '-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
      '--merge-output-format', 'mp4'
    );
  }

  const s = String(startTime || '').trim();
  const e = String(endTime || '').trim();
  if (s || e) {
    args.push('--download-sections', `*${s || '0:00'}-${e || 'inf'}`);
  }

  const tag = isAudio ? 'Audio' : (q === 'best' ? 'Best' : `${q}p`);
  const outTemplate = path.join(outDir, `%(title).80s [${tag}].%(ext)s`);
  args.push('-o', outTemplate, '--', url);
  return args;
}

function startDownload(msg) {
  const { taskId, url, quality, startTime, endTime, outputDir } = msg;
  if (!taskId || !isValidHttpUrl(url)) {
    sendMessage({ type: 'ERROR', taskId, error: 'Invalid URL' });
    return;
  }

  const args = buildYtDlpArgs({ url, quality, startTime, endTime, outputDir });
  let child;
  try {
    child = spawn(getYtDlpBin(), args, { shell: false, windowsHide: true });
  } catch (err) {
    sendMessage({ type: 'ERROR', taskId, error: err?.message || 'yt-dlp not found' });
    return;
  }

  activeProcs.set(taskId, child);
  let stdoutBuf = '';
  let stderrTail = '';
  let finalPath = '';
  let lastProgressAt = 0;

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    const m = trimmed.match(/\[download\]\s+(\d+(?:\.\d+)?)%(?:.*?at\s+([\d.]+)([KMG]i?B)\/s)?/i);
    if (m) {
      const now = Date.now();
      const pct = Math.min(99, Math.round(parseFloat(m[1]) || 0));
      const speedMBps = m[2] ? parseSpeedToMBps(m[2], m[3]) : 0;
      if (now - lastProgressAt >= 250 || pct >= 99) {
        lastProgressAt = now;
        sendMessage({
          type: 'PROGRESS',
          taskId,
          progress: pct,
          speedMBps,
          detail: quality === 'audio-m4a' ? 'yt-dlp Audio (10x)' : 'yt-dlp (10x)'
        });
      }
      return;
    }

    if (path.isAbsolute(trimmed) && fs.existsSync(trimmed)) {
      finalPath = trimmed;
    }
  };

  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() || '';
    for (const line of lines) handleLine(line);
  });

  child.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    stderrTail = (stderrTail + text).slice(-800);
    for (const line of text.split(/\r?\n/)) handleLine(line);
  });

  child.on('error', (err) => {
    activeProcs.delete(taskId);
    const msgErr = err?.code === 'ENOENT'
      ? 'yt-dlp.exe not found in native-host/bin'
      : (err?.message || 'yt-dlp spawn failed');
    sendMessage({ type: 'ERROR', taskId, error: msgErr });
  });

  child.on('close', (code, signal) => {
    if (stdoutBuf.trim()) handleLine(stdoutBuf);
    activeProcs.delete(taskId);
    if (signal) return;
    if (code === 0) {
      sendMessage({
        type: 'DONE',
        taskId,
        filePath: finalPath,
        filename: finalPath ? path.basename(finalPath) : ''
      });
    } else {
      const errLine = stderrTail.split(/\r?\n/).reverse().find((l) => /ERROR:/i.test(l)) || `yt-dlp exited (${code})`;
      sendMessage({ type: 'ERROR', taskId, error: errLine.slice(0, 160) });
    }
  });
}

function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'PING') {
    execFile(getYtDlpBin(), ['--version'], { windowsHide: true }, (err, stdout) => {
      sendMessage({ ok: true, ytdlp: err ? null : String(stdout || '').trim(), portable: fs.existsSync(PORTABLE_YTDLP) });
    });
    return;
  }

  if (msg.type === 'START') {
    startDownload(msg);
    return;
  }

  if (msg.type === 'CANCEL') {
    const child = activeProcs.get(msg.taskId);
    if (child) {
      try { child.kill(); } catch {}
      activeProcs.delete(msg.taskId);
    }
    sendMessage({ type: 'CANCELLED', taskId: msg.taskId });
    return;
  }

  if (msg.type === 'OPEN_PATH' && typeof msg.filePath === 'string' && path.isAbsolute(msg.filePath)) {
    if (!fs.existsSync(msg.filePath)) {
      sendMessage({ ok: false, error: 'File not found' });
      return;
    }
    if (process.platform === 'win32') {
      // Explorer needs /select,"<path>" with the quote AFTER the comma; Node's default quoting
      // wraps the whole arg ("/select,C:\..."), which Explorer misparses and opens Documents instead.
      const winPath = path.normalize(msg.filePath).replace(/"/g, '');
      const argLine = msg.showInFolder ? `/select,"${winPath}"` : `"${winPath}"`;
      spawn('explorer.exe', [argLine], {
        detached: true,
        stdio: 'ignore',
        windowsVerbatimArguments: true
      }).unref();
    } else if (process.platform === 'darwin') {
      const args = msg.showInFolder ? ['-R', msg.filePath] : [msg.filePath];
      spawn('open', args, { detached: true, stdio: 'ignore' }).unref();
    } else {
      const target = msg.showInFolder ? path.dirname(msg.filePath) : msg.filePath;
      spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref();
    }
    sendMessage({ ok: true });
  }
}

let incoming = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  incoming = Buffer.concat([incoming, chunk]);
  while (incoming.length >= 4) {
    const len = incoming.readUInt32LE(0);
    if (len === 0 || len > 10 * 1024 * 1024) {
      incoming = Buffer.alloc(0);
      break;
    }
    if (incoming.length < 4 + len) break;
    const raw = incoming.subarray(4, 4 + len).toString('utf8');
    incoming = incoming.subarray(4 + len);
    try {
      handleMessage(JSON.parse(raw));
    } catch {}
  }
});

function cleanupAll() {
  for (const child of activeProcs.values()) {
    try { child.kill(); } catch {}
  }
  activeProcs.clear();
}
process.stdin.on('end', () => { cleanupAll(); process.exit(0); });
process.stdin.on('close', () => { cleanupAll(); process.exit(0); });
process.on('SIGTERM', () => { cleanupAll(); process.exit(0); });
