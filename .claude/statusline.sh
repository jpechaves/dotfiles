#!/bin/bash
# Claude Code status line: model | folder | git branch | context bar | usage limits
input=$(cat)

model=$(echo "$input" | jq -r '.model.display_name // "Claude"')
dir=$(echo "$input" | jq -r '.workspace.current_dir // .cwd // empty')
used=$(echo "$input" | jq -r '.context_window.used_percentage // empty')
five=$(echo "$input" | jq -r '.rate_limits.five_hour.used_percentage // empty')
week=$(echo "$input" | jq -r '.rate_limits.seven_day.used_percentage // empty')

RST=$'\033[0m'
ORANGE=$'\033[38;2;215;119;87m'
LAVENDER=$'\033[38;2;177;185;249m'
MAG=$'\033[35m'
GREEN=$'\033[32m'
GRAY=$'\033[90m'
YEL=$'\033[33m'
RED=$'\033[31m'

out="${ORANGE}${model}${RST}"

if [ -n "$dir" ]; then
  out="$out ${GRAY}|${RST} ${LAVENDER}$(basename "$dir")${RST}"
  branch=$(git --no-optional-locks -C "$dir" symbolic-ref --short HEAD 2>/dev/null \
    || git --no-optional-locks -C "$dir" rev-parse --short HEAD 2>/dev/null)
  [ -n "$branch" ] && out="$out ${GRAY}|${RST} ${MAG}${branch}${RST}"
fi

if [ -n "$used" ]; then
  pct=$(printf '%.0f' "$used")
  width=10
  filled=$(( pct * width / 100 ))
  [ "$filled" -gt "$width" ] && filled=$width
  [ "$filled" -lt 0 ] && filled=0
  empty=$(( width - filled ))
  fbar=""; ebar=""
  for ((i=0; i<filled; i++)); do fbar+="█"; done
  for ((i=0; i<empty; i++)); do ebar+="█"; done
  out="$out ${GRAY}|${RST} ${GREEN}${fbar}${GRAY}${ebar}${RST} ${pct}%"
fi

color_for() {
  if [ "$1" -ge 90 ]; then printf '%s' "$RED"
  elif [ "$1" -ge 70 ]; then printf '%s' "$YEL"
  else printf '%s' "$GREEN"; fi
}

limits=""
if [ -n "$five" ]; then
  p=$(printf '%.0f' "$five")
  limits="5h:$(color_for "$p")${p}%${RST}"
fi
if [ -n "$week" ]; then
  p=$(printf '%.0f' "$week")
  limits="${limits:+$limits }7d:$(color_for "$p")${p}%${RST}"
fi
[ -n "$limits" ] && out="$out ${GRAY}|${RST} $limits"

printf '%s\n' "$out"
