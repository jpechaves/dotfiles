#!/bin/bash
# Antigravity CLI status line: model | folder | git branch | context bar | usage limits
input=$(cat)

parsed=$(jq -r '
  def active_quotas:
    (.quota // {})
    | to_entries
    | map(select((.value.disabled // false) != true and (.value.remaining_fraction | type) == "number"));
  def pick_quota($re):
    ((.model.id // .model.display_name // "") | ascii_downcase | contains("gemini")) as $is_gem
    | active_quotas
    | map(select(.key | test($re; "i")))
    | (if length > 1 then
         (map(select((.key | ascii_downcase | contains("gemini")) == $is_gem))
          | if length > 0 then . else null end) // .
       else . end)
    | .[0].value.remaining_fraction
    | if type == "number" then ((1 - .) * 100) else null end;
  def pct_str:
    if type == "number" then
      (round | if . < 0 then 0 elif . > 100 then 100 else . end | tostring)
    else "" end;

  [
    (.model.display_name // .model.id // "Antigravity"),
    (.workspace.current_dir // .cwd // ""),
    (.vcs.branch // ""),
    (.context_window.used_percentage | pct_str),
    ((pick_quota("(^|[-_])(5h|five[-_]?hour)($|[-_])") // .rate_limits.five_hour.used_percentage) | pct_str),
    ((pick_quota("(^|[-_])(weekly|7d|seven[-_]?day)($|[-_])") // .rate_limits.seven_day.used_percentage) | pct_str)
  ] | join("\u001f")
' <<< "$input" 2>/dev/null)

IFS=$'\x1f' read -r model dir branch used five week <<< "$parsed"
[ -z "$model" ] && model="Antigravity"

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
  if [ -z "$branch" ]; then
    branch=$(git --no-optional-locks -C "$dir" symbolic-ref --short HEAD 2>/dev/null \
      || git --no-optional-locks -C "$dir" rev-parse --short HEAD 2>/dev/null)
  fi
  [ -n "$branch" ] && out="$out ${GRAY}|${RST} ${MAG}${branch}${RST}"
fi

if [ -n "$used" ]; then
  width=10
  filled=$(( used * width / 100 ))
  empty=$(( width - filled ))
  fbar=""; ebar=""
  for ((i=0; i<filled; i++)); do fbar+="█"; done
  for ((i=0; i<empty; i++)); do ebar+="█"; done
  out="$out ${GRAY}|${RST} ${GREEN}${fbar}${GRAY}${ebar}${RST} ${used}%"
fi

color_for() {
  if [ "$1" -ge 90 ]; then printf '%s' "$RED"
  elif [ "$1" -ge 70 ]; then printf '%s' "$YEL"
  else printf '%s' "$GREEN"; fi
}

limits=""
if [ -n "$five" ]; then
  limits="5h:$(color_for "$five")${five}%${RST}"
fi
if [ -n "$week" ]; then
  limits="${limits:+$limits }7d:$(color_for "$week")${week}%${RST}"
fi
[ -n "$limits" ] && out="$out ${GRAY}|${RST} $limits"

printf '%s\n' "$out"
