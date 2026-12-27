#!/usr/bin/env bash
set -euo pipefail

HOST_NAME="com.shieldblock.ytdlp"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "$(uname -s)" == "Darwin" ]]; then
  BASE_DIRS=(
    "$HOME/Library/Application Support/Google/Chrome"
    "$HOME/Library/Application Support/Chromium"
    "$HOME/Library/Application Support/BraveSoftware/Brave-Browser"
    "$HOME/Library/Application Support/Microsoft Edge"
  )
else
  BASE_DIRS=(
    "$HOME/.config/google-chrome"
    "$HOME/.config/chromium"
    "$HOME/.config/BraveSoftware/Brave-Browser"
    "$HOME/.config/microsoft-edge"
  )
fi

for dir in "${BASE_DIRS[@]}"; do
  manifest="$dir/NativeMessagingHosts/$HOST_NAME.json"
  if [[ -f "$manifest" ]]; then
    rm -f "$manifest"
    echo "Removed $manifest"
  fi
done

if [[ -f "$SCRIPT_DIR/shieldblock-ytdlp-host.sh" ]]; then
  rm -f "$SCRIPT_DIR/shieldblock-ytdlp-host.sh"
  echo "Removed $SCRIPT_DIR/shieldblock-ytdlp-host.sh"
fi

echo "ShieldBlock Native yt-dlp Bridge uninstalled."
