#!/usr/bin/env bash
# Usage: ./sync.sh push|pull
# push = Herdr home -> repo, pull = repo -> Herdr home
# Asks once per layout (its .json, .svg and same-named mod folder travel together).
# Answers: Enter or y = copy, n = skip, a = copy this and all the rest, q = quit.
# Layouts that are already identical are skipped silently.
set -euo pipefail
mode="${1:-}"
repo="$(cd "$(dirname "$0")" && pwd)"
herdr="$HOME/.config/herdr-app"
case "${1:-}" in
  push) src="$herdr"; dst="$repo" ;;
  pull) src="$repo";  dst="$herdr" ;;
  *) echo "usage: $0 push|pull" >&2; exit 1 ;;
esac

same() { # $1 = src path, $2 = dst path
  [ -e "$2" ] || return 1
  if [ -d "$1" ]; then
    diff -rq -x gpui-kit.d.ts -x jsconfig.json "$1" "$2" >/dev/null 2>&1
  else
    cmp -s "$1" "$2"
  fi
}

copy() { # $1 = rel path
  local rel="$1"
  mkdir -p "$(dirname "$dst/$rel")"
  if [ -d "$src/$rel" ]; then
    mkdir -p "$dst/$rel"
    cp -rf "$src/$rel/." "$dst/$rel/"
    rm -f "$dst/$rel/gpui-kit.d.ts" "$dst/$rel/jsconfig.json"
  else
    cp -f "$src/$rel" "$dst/$rel"
  fi
  echo "  $mode  $rel"
}

# Group manifest entries by layout name: layouts/foo.json, layouts/foo.svg and mods/foo -> "foo".
declare -A files=()
names=()
while IFS= read -r rel || [ -n "$rel" ]; do
  rel="${rel%$'\r'}"
  [ -z "$rel" ] && continue
  case "$rel" in \#*) continue ;; esac
  name="${rel##*/}"; name="${name%.*}"
  [ -z "${files[$name]+x}" ] && names+=("$name")
  files[$name]+="$rel"$'\n'
done < "$repo/manifest.txt"

all=0
for name in "${names[@]}"; do
  todo=(); state="new"
  while IFS= read -r rel; do
    [ -z "$rel" ] && continue
    if [ ! -e "$src/$rel" ]; then echo "missing: $src/$rel" >&2; continue; fi
    same "$src/$rel" "$dst/$rel" && continue
    todo+=("$rel")
    [ -e "$dst/$rel" ] && state="changed"
  done <<< "${files[$name]}"
  if [ ${#todo[@]} -eq 0 ]; then echo "same  $name"; continue; fi
  if [ "$all" -eq 0 ]; then
    read -r -p "$1 $name ($state: ${todo[*]##*/})? [Y/n/a/q] " ans </dev/tty
    case "$ans" in
      ""|y|Y) ;;
      a|A) all=1 ;;
      q|Q) echo "stopped"; break ;;
      *) echo "skip  $name"; continue ;;
    esac
  fi
  for rel in "${todo[@]}"; do copy "$rel"; done
done
