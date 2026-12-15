#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN_SRC="$ROOT/src-tauri/target/release/ronin-deck"
ICON_SRC="$ROOT/ronin-deck/assets/brand/app-icon.svg"
DESKTOP_SRC="$ROOT/native/ronin-deck.desktop"

if [[ ! -x "$BIN_SRC" ]]; then
  echo "Release binary not found at $BIN_SRC — building..."
  (cd "$ROOT/src-tauri" && cargo build --release)
fi

mkdir -p "$HOME/.local/bin" \
         "$HOME/.local/share/applications" \
         "$HOME/.local/share/icons/hicolor/scalable/apps"

install -m 755 "$BIN_SRC" "$HOME/.local/bin/ronin-deck"
install -m 644 "$ICON_SRC" "$HOME/.local/share/icons/hicolor/scalable/apps/ronin-deck.svg"
sed "s|^Exec=.*|Exec=$HOME/.local/bin/ronin-deck|" "$DESKTOP_SRC" > "$HOME/.local/share/applications/ronin-deck.desktop"
chmod 644 "$HOME/.local/share/applications/ronin-deck.desktop"

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" || true
fi

echo "Installed Ronin Deck launcher:"
echo "  Binary:  $HOME/.local/bin/ronin-deck"
echo "  Icon:    $HOME/.local/share/icons/hicolor/scalable/apps/ronin-deck.svg"
echo "  Desktop: $HOME/.local/share/applications/ronin-deck.desktop"
