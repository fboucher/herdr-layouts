#!/usr/bin/env bash
# Usage: ./sync.sh push|pull
# push = Herdr home -> repo, pull = repo -> Herdr home
# Asks once per layout (its .json, .svg and same-named mod folder travel together).
# Answers: Enter or y = copy, n = skip, a = copy this and all the rest, q = quit.
# Layouts that are already identical are skipped silently.
# On push, if untracked custom layouts exist in Herdr home, offers a tour to add them.
set -euo pipefail
shopt -s nullglob
mode="${1:-}"
repo="$(cd "$(dirname "$0")" && pwd)"
herdr="${HERDR_HOME:-$HOME/.config/herdr-app}"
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

is_shipped() { # $1 = top-level key in installed.json ("layout:<name>" or "<mod>")
  [ -f "$herdr/installed.json" ] &&
    awk -v k="\"$1\"" '
      index($0, k) {
        rest = substr($0, index($0, k) + length(k))
        if (rest ~ /^[[:space:]]*:[[:space:]]*\{/) { found = 1; exit }
      }
      END { exit !found }
    ' "$herdr/installed.json"
}

json_values() { # $1 = file, $2 = key
  grep -oE "\"$2\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" "$1" 2>/dev/null |
    sed -E "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"([^\"]*)\".*/\1/" |
    awk '!seen[$0]++' || true
}

append_manifest() { # $1 = rel path
  if [ -s "$repo/manifest.txt" ] && [ "$(tail -c 1 "$repo/manifest.txt" | wc -l)" -eq 0 ]; then
    printf '\n' >> "$repo/manifest.txt"
  fi
  printf '%s\n' "$1" >> "$repo/manifest.txt"
  tracked[$1]=1
}

# Group manifest entries by layout name: layouts/foo.json, layouts/foo.svg and mods/foo -> "foo".
declare -A files=()
declare -A tracked=()
names=()
while IFS= read -r rel || [ -n "$rel" ]; do
  rel="${rel%$'\r'}"
  [ -z "$rel" ] && continue
  case "$rel" in \#*) continue ;; esac
  tracked[$rel]=1
  name="${rel##*/}"; name="${name%.*}"
  [ -z "${files[$name]+x}" ] && names+=("$name")
  files[$name]+="$rel"$'\n'
done < "$repo/manifest.txt"

all=0
quit=0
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
      q|Q) echo "stopped"; quit=1; break ;;
      *) echo "skip  $name"; continue ;;
    esac
  fi
  for rel in "${todo[@]}"; do copy "$rel"; done
done

# On push, offer to tour untracked custom layouts in Herdr home and add them to manifest.txt.
if [ "$mode" = "push" ] && [ "$quit" -eq 0 ] && [ -d "$herdr/layouts" ]; then
  untracked=()
  for f in "$herdr"/layouts/*.json; do
    name="$(basename "$f" .json)"
    [ -n "${tracked[layouts/$name.json]+x}" ] && continue
    is_shipped "layout:$name" && continue
    untracked+=("$name")
  done

  if [ ${#untracked[@]} -gt 0 ]; then
    echo ""
    read -r -p "${#untracked[@]} untracked layout(s) found (${untracked[*]}). Tour to add? [y/N] " ans </dev/tty
    case "$ans" in
      y|Y)
        add_all=0
        for name in "${untracked[@]}"; do
          json="$herdr/layouts/$name.json"
          cand=("layouts/$name.json")
          mod_dirs=()

          while IFS= read -r m; do
            [ -z "$m" ] && continue
            is_shipped "$m" && continue
            [ -d "$herdr/mods/$m" ] && mod_dirs+=("mods/$m")
          done <<< "$(json_values "$json" "mod")"

          if [ -f "$herdr/layouts/$name.svg" ] && [ -z "${tracked[layouts/$name.svg]+x}" ]; then
            cand+=("layouts/$name.svg")
          fi

          while IFS= read -r prev; do
            [ -z "$prev" ] && continue
            case "$prev" in /*|*..*) continue ;; esac
            [ -f "$herdr/$prev" ] || continue
            [ "$prev" = "layouts/$name.svg" ] && continue
            [ -n "${tracked[$prev]+x}" ] && continue
            covered=0
            for md in "${mod_dirs[@]}"; do
              case "$prev" in "$md"/*) covered=1; break ;; esac
            done
            [ "$covered" -eq 1 ] && continue
            cand+=("$prev")
          done <<< "$(json_values "$json" "preview")"

          while IFS= read -r theme; do
            [ -z "$theme" ] && continue
            rel="themes/$theme.json"
            [ -f "$herdr/$rel" ] || continue
            [ -n "${tracked[$rel]+x}" ] && continue
            cand+=("$rel")
          done <<< "$(json_values "$json" "theme")"

          for md in "${mod_dirs[@]}"; do
            [ -n "${tracked[$md]+x}" ] && continue
            cand+=("$md")
          done

          if [ "$add_all" -eq 0 ]; then
            read -r -p "add $name (${cand[*]})? [y/N/a/q] " ans </dev/tty
            case "$ans" in
              y|Y) ;;
              a|A) add_all=1 ;;
              q|Q) echo "stopped"; break ;;
              *) echo "skip  $name"; continue ;;
            esac
          fi

          for rel in "${cand[@]}"; do
            append_manifest "$rel"
            copy "$rel"
          done
        done
        ;;
    esac
  fi
fi
