# ShieldBlock

A fast, lightweight **Chrome Manifest V3** extension for ad blocking, popup/popunder protection, privacy hygiene, video player cleanup, and background multi-segment video downloading — with zero build step and minimal background overhead.

---

## Screenshots

### Popup — Shield & Quick Controls
![ShieldBlock Popup - Shield Tab](docs/screenshots/popup-shield.png)

### Popup — Built-In Download Manager
![ShieldBlock Popup - Downloads Tab](docs/screenshots/popup-downloads.png)

### Settings — Quick Guide & Filter Lists
![ShieldBlock Settings - Filter Lists](docs/screenshots/options-top.png)

### Settings — Custom Filters & List Import
![ShieldBlock Settings - Custom Filters](docs/screenshots/options-rules.png)

### Settings — Behavior, Allowlist & Auto-Learned Trackers
![ShieldBlock Settings - Behavior and Trackers](docs/screenshots/options-behavior.png)

### Video Player — Play Controls, Hover Toolbar, Source Selector & Seekbar Preview
![ShieldBlock Video Player Controls and Seekbar Preview](docs/screenshots/video-player-preview.png)

### Local Verification & Video Test Page
![ShieldBlock Verification Fixture](docs/screenshots/test-page.png)

---

## Features

### 1. Native Network Ad & Tracker Blocking
- Runs directly in Chrome's C++ `declarativeNetRequest` engine (**zero JavaScript per network request** and native badge counts).
- Ships with **8 pre-compiled static rulesets** (~29,000 default-enabled rules, comfortably within Chrome's 30,000 guaranteed floor):
  - **Built-in Filters**: Core ad, badware, privacy, quick-fix, and unbreak rules
  - **EasyList** & **EasyPrivacy**
  - **Online Malicious URL Blocklist** (URLHaus)
  - **Peter Lowe's Ad & Tracking Server List**
  - Optional toggleable lists: **Cookie Notices**, **Social Widgets**, and **Annoyances & Overlays**
- Supports standard adblock filter syntax in **My Filters** (`||domain.com^`, `@@||allow.com^`, `$script,3p,domain=...`, `$popup`, `##.selector`, `site.com##.selector`, `site.com##.selector:remove()`, `site.com#@#.selector`), plus `.txt` file import and URL subscription fetch.

### 2. Anti-Adblock Local Surrogate Stubs
- Redirects high-profile ad/analytics scripts (`ima3.js`, `adsbygoogle.js`, `analytics.js`, `gtag.js`, `gtm.js`, `gpt.js`, etc.) locally to lightweight no-op stubs bundled in `stubs/`.
- Prevents "Ad Blocker Detected" walls and keeps video players running cleanly without sending any network request or tracking data.

### 3. Privacy Hygiene
- **Tracking URL Parameter Stripping & Link Hygiene**: Strips global tracking parameters (`utm_*`, `fbclid`, `gclid`, `dclid`, `msclkid`, `yclid`, `twclid`, `ttclid`, `mc_cid`, `mc_eid`, `igshid`, `_hsenc`, `mkt_tok`, etc.) plus site-specific parameters on YouTube, Amazon, X/Twitter, Reddit, Spotify, LinkedIn, TikTok, eBay, AliExpress, and Shopee across `main_frame` and `sub_frame` natively in Chrome's network stack, blocks `<a ping>` hyperlink auditing beacons, and unwraps outbound tracking redirects (Google, YouTube, Facebook, Instagram, Reddit, Steam) directly on click.
- **Cross-Site Tracker Auto-Learning**: Runs a single lightweight idle check per page load (`performance.getEntriesByType('resource')`) — skipping trusted CDNs, fonts, captchas, and payment providers. Any unknown third-party tracker seen across **3+ distinct sites** is automatically blocked as a third-party sub-resource and listed in Settings where you can trust or clear it anytime.
- **Automatic Cookie Banner Rejection**: Detects major Consent Management Platform (CMP) banners and clicks **Reject All / Decline / Only Necessary** automatically, then clears any `overflow: hidden` scroll-lock and stops after 4 seconds (0% ongoing CPU).

### 4. Popup, Popunder & Ghost Click-Shield Protection
- Intercepts `window.open()`, synthetic off-DOM `<a target="_blank">.click()`, and overlay click-hijacks at `document_start` in the page's `MAIN` world (`Off` / `Balanced` / `Strict` modes), with an optional **"Allow once"** toast.
- Automatically detects and removes invisible ghost click-shields (`opacity: 0.0001` / `0.01`, full-viewport or iframe-covering empty `fixed`/`absolute` divs) and closes bypassed popup-ad tabs via `webNavigation.onCreatedNavigationTarget`.

### 5. Cosmetic Selector Removal & Interactive Element Picker
- Injects validated `<style>` rules at `document_start` to prevent flicker, paired with idle-debounced, `requestAnimationFrame`-batched DOM removal.
- Includes a **lazy-injected Element Picker** (**Hide an Ad** in the popup — 0 bytes loaded during normal browsing) with `↑`/`↓` parent/child selection, live match count, hide preview, and automatic rule saving (`hostname##selector`).

### 6. Video Player Enhancements & YouTube Auto-Skip
- **Video Click-Ad Guard & Clean Player**: Peels stacked click-hijack overlays over `<video>` in a single click so videos play on the 1st click, unblocks the bottom control bar, and offers a one-click **Clean Video** mode (strips hostile overlays/custom player clutter while keeping the live `<video>` element intact so `blob:` / HLS streams keep playing).
- **Smart Native Controls & Default Mute**: Forces native `<video controls>` only when needed (automatically avoiding double controls on players that already show visible controls), mutes videos once on load without fighting manual unmuting, and clears `nodownload` / `disablePictureInPicture`.
- **Hover Video Bar**: Floating Shadow DOM bar on videos with `-10s`, `+10s`, **Clean**, **Enhance** (GPU-composited sharpening/contrast/color presets: `Off` → `Sharp` → `Vivid` → `Bright`), **PiP**, **Clip** (`In` / `Out` / `Full` range capture), **Source** (auto-appears when a player exposes multiple `<source>` tags, server/mirror options, or quality switchers), **Quality** (`Best` / `1080p` / `720p` / `480p` / `360p` / `Audio (.m4a)` lossless stream copy), and **Download**.
- **Seekbar Thumbnail Preview**: Hovering over the bottom seekbar shows exact timestamps plus live frame thumbnails (including on-demand single-segment HLS preview for unplayed timestamps).
- **Keyboard Shortcuts** (also relayed seamlessly from the outer page into embedded video iframes):
  - `Space` / `K`: Play / Pause
  - `←` / `J`: Seek `-10s` (`Shift + ←`: `-30s`)
  - `→` / `L`: Seek `+10s` (`Shift + →`: `+30s`)
  - `M`: Mute / Unmute
  - `F`: Fullscreen
- **Auto-Skip YouTube Ads**: Dedicated YouTube-only script that auto-clicks Skip, mutes & fast-forwards unskippable ads, restores your original volume/speed when the ad ends, and hides YouTube ad slots.

### 7. Background 10x Multi-Segment Video Downloader & Manager
- **5-Tier Download Support**: Handles direct `http(s)` `.mp4`/`.webm`, `Blob` URLs, sniffed `.m3u8` HLS streams (including disguised playlists without `.m3u8` in the URL), AES-128 encrypted HLS, byte-range HLS, and a `MediaRecorder` live capture fallback.
- **On-Demand Background Worker**: Runs 10-way parallel HLS segment downloads and lossless in-browser `.ts → .mp4` remuxing (with duration patching, `0`-rebased timestamps, and an `mfra` seek index) inside an on-demand **Offscreen Document** — so downloads **keep running even if you close or switch away from the video tab**, and close automatically when idle.
- **Clip Range, Quality & Lossless Audio (.m4a)**: Download either the full video or only the segments between a custom **Start** and **End** time, at your chosen resolution — or choose **Audio (.m4a)** to extract the original audio track with zero re-encoding.
- **Download Manager Tab**: Monitor live progress (`%`, `MB/s`, segment count), **Pause / Resume** (keeping already-downloaded segments), **Pause All / Resume All**, **Open File**, **Open Folder**, **Remove**, or paste any `.m3u8`/`.mp4` URL directly.

### 8. Page Speed Optimizer
- **Lazy Load Offscreen Images & Videos**: Applies `loading="lazy"` + `decoding="async"` to below-the-fold images and `loading="lazy"` + `preload="none"` (with `IntersectionObserver` fallback) to below-the-fold videos while leaving above-the-fold hero media untouched.
- **Viewport-Only HTML Rendering**:
  - **Smart CSS (default)**: Uses `content-visibility: auto` + measured `contain-intrinsic-size` (two-phase Read-Then-Write batching) so Chrome skips offscreen layout/paint without breaking SPAs or Ctrl+F search.
  - **Strict DOM Defer (optional)**: Detaches qualifying static offscreen blocks into exact-height placeholders and restores them on scroll, print, or `#anchor` navigation.

---

## Installation (Load Unpacked in Chrome)

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this project folder:
   ```text
   ad-blocker-extension
   ```
4. Click the **ShieldBlock** icon in the toolbar to open the popup, or click **All Settings →** for filter lists and advanced options.

---

## Optional: Fast 1-Click YouTube Downloads (`yt-dlp` Setup)

Chrome extensions cannot bundle or auto-run native `.exe` binaries for security reasons. All standard web video sites (HLS `.m3u8`, `.mp4`, `.webm`) work **out of the box with zero setup**.

For **fast 10× parallel YouTube `.m4a` audio & `.mp4` video downloads** (including Clip `In`–`Out` trimming), follow this one-time 30-second setup (Windows, macOS, or Linux):

### Prerequisites
- **Node.js** ([nodejs.org](https://nodejs.org/)) — runs the lightweight local bridge script.
- **`yt-dlp`** — installed automatically by the setup script below (via `pip` / `brew`).
- **FFmpeg** *(optional, recommended)* — needed for merging 1080p/4K video+audio into `.mp4` and trimming Clip ranges (`winget install Gyan.FFmpeg` on Windows, `brew install ffmpeg` on macOS, `sudo apt install ffmpeg` on Ubuntu/Debian).

### One-Time Install
1. Open `chrome://extensions`, enable **Developer mode**, and copy **ShieldBlock's 32-character Extension ID**.
2. Run the installer for your OS:

**Windows (PowerShell):**
```powershell
powershell -ExecutionPolicy Bypass -File "native-host\install-host.ps1" -ExtensionId <YOUR_32_CHAR_EXTENSION_ID>
```

**macOS & Linux (Terminal):**
```bash
chmod +x native-host/install-host.sh native-host/uninstall-host.sh
./native-host/install-host.sh <YOUR_32_CHAR_EXTENSION_ID>
```

3. Reload **ShieldBlock** in `chrome://extensions` and refresh YouTube. Clicking **Download** on any YouTube video now saves directly to your `Downloads` folder via **`yt-dlp 10x`** (supports Chrome, Chromium, Brave, and Edge).

### Keep `yt-dlp` Up to Date
If YouTube changes its stream format in the future, update `yt-dlp` with one command:
```bash
pip install --upgrade yt-dlp   # or: brew upgrade yt-dlp
```

### Uninstall Native Bridge
- **Windows**: `powershell -ExecutionPolicy Bypass -File "native-host\uninstall-host.ps1"`
- **macOS / Linux**: `./native-host/uninstall-host.sh`

---

## Project Structure

```text
ad-blocker-extension/
├── manifest.json                 # Manifest V3 configuration
├── background/
│   └── service-worker.js         # Minimal event-only SW: DNR init, offscreen lifecycle, downloads, tracker learner
├── offscreen/
│   ├── hls-worker.html           # On-demand offscreen document (closed when idle)
│   └── hls-worker.js             # 10x parallel HLS downloader, AES-128 decryptor, seekable MP4/M4A remuxer
├── native-host/
│   ├── shieldblock-ytdlp-host.mjs # Cross-platform Node.js Chrome Native Messaging bridge for yt-dlp
│   ├── shieldblock-ytdlp-host.cmd # Windows launcher for Chrome Native Messaging
│   ├── install-host.ps1          # One-time Windows installer (installs yt-dlp & registers BOM-free manifest)
│   ├── uninstall-host.ps1        # Cleanly removes Windows Native Messaging registry entries & manifest
│   ├── install-host.sh           # One-time macOS & Linux installer (Chrome, Chromium, Brave, Edge)
│   └── uninstall-host.sh         # Cleanly removes macOS & Linux Native Messaging manifests
├── content/
│   ├── popup-blocker-main.js     # MAIN-world popup/popunder guard, video click guard, media URL sniffer
│   ├── hls-downloader.js         # Shared isolated-world helpers, HLS preview support, MediaRecorder fallback
│   ├── video-enhancer.js         # Clean Player, Force Controls, Seek Preview, Keyboard Shortcuts, Video Bar
│   ├── ad-remover.js             # Cosmetic CSS/DOM removal, ghost click-shield cleaner, popup toast, router
│   ├── perf-optimizer.js         # Lazy media, viewport-only rendering, cookie auto-reject, tracker reporter
│   ├── youtube-ad-skipper.js     # YouTube-only ad auto-skipper & slot hider
│   └── element-picker.js         # Lazy-injected Shadow DOM interactive selector picker
├── popup/                        # Toolbar popup UI (Shield + Downloads tabs)
├── options/                      # Full settings & filter list management dashboard
├── shared/                       # Defaults, filter parser, direct DNR sync
├── rules/                        # Pre-compiled MV3 DNR rulesets, surrogates, param stripper, cosmetic bundle
├── stubs/                        # Local no-op surrogate scripts (IMA3, AdSense, Analytics, GTM, No-op)
├── vendor/
│   └── mux.min.js                # Lossless MPEG-TS -> MP4 transmuxer (loaded on demand)
├── scripts/
│   ├── generate-icons.mjs        # Generates 16x16, 48x48, 128x128 PNG icons
│   └── update-lists.mjs          # Compiles upstream filter lists into MV3 static rulesets
└── tests/
    ├── ubo-and-rules.test.mjs    # Automated MV3 manifest, ruleset, parser & module tests
    └── test-page.html            # Local verification fixture page
```

---

## Development & Maintenance

### Run Automated Tests
```powershell
node --test tests/ubo-and-rules.test.mjs
```

### Refresh Bundled Filter Lists
```powershell
node scripts/update-lists.mjs
```

### Regenerate Extension Icons
```powershell
node scripts/generate-icons.mjs
```
