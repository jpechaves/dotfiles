# Prints one stat per line as key=value, then "## ps" and the top processes
# ("cpu% rss_kb name"). Read-only. Runs on macOS and Linux.
echo "os=$(uname -s)"
echo "host=$(hostname)"
if [ "$(uname -s)" = Darwin ]; then
  # top's first sample is an average since boot; the second covers one second.
  top -l 2 -n 0 -s 1 | grep -E '^(CPU usage|Load Avg)' | tail -2 | awk '
    /CPU usage/ { gsub("%", ""); print "cpu_user=" $3; print "cpu_sys=" $5 }
    /Load Avg/ { sub(/^Load Avg: */, ""); sub(/ *$/, ""); print "load=" $0 }'
  page=$(sysctl -n hw.pagesize)
  # Activity Monitor's "Memory Used": app memory + wired + compressed.
  vm_stat | awk -v p="$page" '
    /^Anonymous pages/ { a = $3 } /^Pages purgeable/ { pu = $3 }
    /^Pages wired down/ { w = $4 } /^Pages occupied by compressor/ { c = $5 }
    END { printf "mem_used=%.0f\n", (a - pu + w + c) * p }'
  echo "mem_total=$(sysctl -n hw.memsize)"
  echo "mem_free_pct=$(sysctl -n kern.memorystatus_level)"
  sysctl -n vm.swapusage | awk '{ v = $6; sub("M", "", v); printf "swap_used=%.0f\n", v * 1048576 }'
  echo "cores=$(sysctl -n hw.ncpu)"
  echo "chip=$(sysctl -n machdep.cpu.brand_string)"
  boot=$(sysctl -n kern.boottime | sed 's/^{ sec = \([0-9]*\).*/\1/')
  echo "uptime=$(( $(date +%s) - boot ))"
  # The Data volume holds what Finder counts; / is the sealed system snapshot.
  df -k /System/Volumes/Data | awk 'NR == 2 { printf "disk_total=%.0f\ndisk_used=%.0f\n", $2 * 1024, ($2 - $4) * 1024 }'
  pmset -g batt | awk -F'; *' '
    /AC Power/ { print "batt_ac=1" }
    /%/ { n = split($1, a, "\t"); pct = a[n]; sub("%", "", pct); print "batt_pct=" pct; print "batt_state=" $2
          if (match($3, /[0-9]+:[0-9]+/)) print "batt_left=" substr($3, RSTART, RLENGTH) }'
  netstat -ibn | awk '/^en[0-9]+ .*<Link#/ { if (NF >= 11) { rx += $7; tx += $10 } else { rx += $6; tx += $9 } }
    END { printf "net_rx=%.0f\nnet_tx=%.0f\n", rx, tx }'
  echo "## ps"
  ps -Aceo %cpu=,rss=,comm= -r | grep -vE ' (top|ps|sh|awk|grep|head)$' | head -5
else
  s1=$(head -1 /proc/stat); sleep 1; s2=$(head -1 /proc/stat)
  printf '%s\n%s\n' "$s1" "$s2" | awk '
    { u = $2 + $3; s = $4 + $7 + $8; t = 0; for (i = 2; i <= NF; i++) t += $i }
    NR == 1 { u1 = u; s1 = s; t1 = t }
    NR == 2 && t > t1 { printf "cpu_user=%.1f\ncpu_sys=%.1f\n", 100 * (u - u1) / (t - t1), 100 * (s - s1) / (t - t1) }'
  awk '{ print "load=" $1 ", " $2 ", " $3 }' /proc/loadavg
  awk '/^MemTotal:/ { t = $2 } /^MemAvailable:/ { a = $2 } /^SwapTotal:/ { st = $2 } /^SwapFree:/ { sf = $2 }
    END { printf "mem_total=%.0f\nmem_used=%.0f\nswap_used=%.0f\nmem_free_pct=%.0f\n", t * 1024, (t - a) * 1024, (st - sf) * 1024, 100 * a / t }' /proc/meminfo
  echo "cores=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo)"
  echo "chip=$(awk -F': *' '/^model name/ { print $2; exit }' /proc/cpuinfo)"
  awk '{ printf "uptime=%.0f\n", $1 }' /proc/uptime
  df -kP / | awk 'NR == 2 { printf "disk_total=%.0f\ndisk_used=%.0f\n", $2 * 1024, $3 * 1024 }'
  if [ -r /sys/class/power_supply/BAT0/capacity ]; then
    echo "batt_pct=$(cat /sys/class/power_supply/BAT0/capacity)"
    echo "batt_state=$(tr 'A-Z' 'a-z' < /sys/class/power_supply/BAT0/status)"
  fi
  # Skip loopback and container bridges, which repeat traffic already counted.
  awk -F'[: ]+' 'NR > 2 && $2 != "lo" && $2 !~ /^(docker|veth|br-)/ { rx += $3; tx += $11 }
    END { printf "net_rx=%.0f\nnet_tx=%.0f\n", rx, tx }' /proc/net/dev
  echo "## ps"
  ps -eo pcpu=,rss=,comm= --sort=-pcpu 2>/dev/null | grep -vE ' (ps|sh|awk|grep|head)$' | head -5
fi
