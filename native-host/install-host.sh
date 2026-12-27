#!/usr/bin/env bash
set -euo pipefail

HOST_NAME="com.shieldblock.ytdlp"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LAUNCHER_PATH="$SCRIPT_DIR/shieldblock-ytdlp-host.sh"
HOST_MJS="$SCRIPT_DIR/shieldblock-ytdlp-host.mjs"
EXT_ID="${1:-}"

if [[ "$EXT_ID" == "--extension-id" ]]; then
  EXT_ID="${2:-}"
fi

echo ""
echo "=== ShieldBlock Native yt-dlp Bridge Installer (macOS / Linux) ==="

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for cand in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    if [[ -x "$cand" ]]; then NODE_BIN="$cand"; break; fi
  done
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "Error: Node.js is required but was not found. Install it from https://nodejs.org/" >&2
  exit 1
fi

YTDLP_BIN="$(command -v yt-dlp || true)"
if [[ -z "$YTDLP_BIN" ]]; then
  for cand in "$SCRIPT_DIR/bin/yt-dlp" "$HOME/.local/bin/yt-dlp" /opt/homebrew/bin/yt-dlp /usr/local/bin/yt-dlp /usr/bin/yt-dlp; do
    if [[ -x "$cand" ]]; then YTDLP_BIN="$cand"; break; fi
  done
fi

if [[ -z "$YTDLP_BIN" ]]; then
  echo "yt-dlp not found. Attempting automatic install..."
  if [[ "$(uname -s)" == "Darwin" ]] && command -v brew >/dev/null 2>&1; then
    brew install yt-dlp
  elif command -v pip3 >/dev/null 2>&1; then
    pip3 install --user --upgrade yt-dlp
  elif command -v pip >/dev/null 2>&1; then
    pip install --user --upgrade yt-dlp
  else
    echo "Please install yt-dlp manually (e.g. 'brew install yt-dlp' or 'pip3 install --user yt-dlp') and re-run." >&2
    exit 1
  fi
else
  echo "Found yt-dlp: $YTDLP_BIN"
fi

if [[ -z "$EXT_ID" ]]; then
  echo ""
  echo "Open chrome://extensions, copy ShieldBlock's 32-character ID, and paste it below:"
  read -r -p "Extension ID: " EXT_ID
fi

if [[ ! "$EXT_ID" =~ ^[a-p]{32}$ ]]; then
  echo "Error: Invalid Chrome Extension ID '$EXT_ID'. Expected 32 lowercase letters (a-p)." >&2
  exit 1
fi

# Create executable launcher with absolute node path (macOS GUI Chrome has a minimal PATH)
cat > "$LAUNCHER_PATH" <<EOF
#!/usr/bin/env bash
export PATH="/opt/homebrew/bin:/usr/local/bin:\$HOME/.local/bin:\$PATH"
exec "$NODE_BIN" "$HOST_MJS"
EOF
chmod +x "$LAUNCHER_PATH" "$HOST_MJS"

MANIFEST_JSON=$(cat <<EOF
{
  "name": "$HOST_NAME",
  "description": "ShieldBlock portable yt-dlp downloader bridge",
  "path": "$LAUNCHER_PATH",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://$EXT_ID/"
  ]
}
EOF
)

TARGETS=()
if [[ "$(uname -s)" == "Darwin" ]]; then
  BASE_DIRS=(
    "$HOME/Library/Application Support/Google/Chrome"
    "$HOME/Library/Application Support/Chromium"
    "$HOME/Library/Application Support/BraveSoftware/Brave-Browser"
    "$HOME/Library/Application Support/Microsoft Edge"
  )
  DEFAULT_DIR="$HOME/Library/Application Support/Google/Chrome"
else
  BASE_DIRS=(
    "$HOME/.config/google-chrome"
    "$HOME/.config/chromium"
    "$HOME/.config/BraveSoftware/Brave-Browser"
    "$HOME/.config/microsoft-edge"
  )
  DEFAULT_DIR="$HOME/.config/google-chrome"
fi

for dir in "${BASE_DIRS[@]}"; do
  if [[ -d "$dir" ]]; then
    TARGETS+=("$dir/NativeMessagingHosts")
  fi
done
if [[ ${#TARGETS[@]} -eq 0 ]]; then
  TARGETS+=("$DEFAULT_DIR/NativeMessagingHosts")
fi

echo ""
for tdir in "${TARGETS[@]}"; do
  mkdir -p "$tdir"
  printf '%s\n' "$MANIFEST_JSON" > "$tdir/$HOST_NAME.json"
  echo "Installed manifest: $tdir/$HOST_NAME.json"
done

echo ""
echo "Installed successfully!"
echo "  Launcher: $LAUNCHER_PATH"
echo "  Allowed:  chrome-extension://$EXT_ID/"
echo "Reload ShieldBlock in chrome://extensions and click Download on any YouTube video!"
