#!/usr/bin/env bash
# Usage: ./sync.sh push|pull
# push = Herdr home -> repo, pull = repo -> Herdr home
set -euo pipefail
repo="$(cd "$(dirname "$0")" && pwd)"
herdr="$HOME/.config/herdr-app"
case "${1:-}" in
  push) src="$herdr"; dst="$repo" ;;
  pull) src="$repo";  dst="$herdr" ;;
  *) echo "usage: $0 push|pull" >&2; exit 1 ;;
esac
while IFS= read -r rel || [ -n "$rel" ]; do
  rel="${rel%$'\r'}"
  [ -z "$rel" ] && continue
  case "$rel" in \#*) continue ;; esac
  if [ ! -e "$src/$rel" ]; then echo "missing: $src/$rel" >&2; continue; fi
  mkdir -p "$(dirname "$dst/$rel")"
  if [ -d "$src/$rel" ]; then
    mkdir -p "$dst/$rel"
    cp -rf "$src/$rel/." "$dst/$rel/"
    rm -f "$dst/$rel/gpui-kit.d.ts" "$dst/$rel/jsconfig.json"
  else
    cp -f "$src/$rel" "$dst/$rel"
  fi
  echo "$1  $rel"
done < "$repo/manifest.txt"
