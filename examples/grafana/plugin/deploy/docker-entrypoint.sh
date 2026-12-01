#!/bin/sh
set -eu

plugin_root="${GF_PATHS_PLUGINS:-/var/lib/grafana/plugins}"
source_plugin=/usr/share/grafana/plugins/sbintuitions-monitor-app
target_plugin="${plugin_root%/}/sbintuitions-monitor-app"

mkdir -p "${plugin_root}"
if [ -L "${target_plugin}" ]; then
  ln -sfn "${source_plugin}" "${target_plugin}"
elif [ -d "${target_plugin}" ] && rmdir "${target_plugin}" 2>/dev/null; then
  # 旧imageのcopy-upが残した空directoryだけを置き換える。
  ln -s "${source_plugin}" "${target_plugin}"
elif [ ! -e "${target_plugin}" ]; then
  ln -s "${source_plugin}" "${target_plugin}"
fi

exec /run.sh "$@"
