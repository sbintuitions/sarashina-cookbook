#!/bin/sh
set -eu

image="${1:?usage: plugin-image-volume-test.sh IMAGE}"
script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
repo_root="$(CDPATH= cd -- "${script_dir}/.." && pwd)"
prefix="sm-plugin-volume-$$"
volume="${prefix}-data"
container="${prefix}-grafana"
password="volume-test-only"
provisioning_required="plugins/sarashina.yml"
if [ -f "${repo_root}/provisioning/${provisioning_required}" ]; then
  provisioning_root="${repo_root}/provisioning"
elif [ -f "${repo_root}/../compose/provisioning/${provisioning_required}" ]; then
  provisioning_root="${repo_root}/../compose/provisioning"
else
  echo "required provisioning file not found in source or cookbook layout: ${provisioning_required}" >&2
  exit 1
fi

cleanup() {
  docker rm --force --time 1 "${container}" >/dev/null 2>&1 || true
  docker volume rm "${volume}" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

# 初回起動のcopy-upに頼れない、pluginを持たない非空volumeを再現する。
docker volume create "${volume}" >/dev/null
docker run --rm --entrypoint sh --user 0:0 --volume "${volume}:/data" \
  --volume "${repo_root}/tests/fixtures/existing-volume-app:/fixture:ro" "${image}" \
  -c 'mkdir -p /data/plugins/sbintuitions-monitor-app /data/plugins/sarashina-existing-test-app && cp /fixture/plugin.json /fixture/module.js /data/plugins/sarashina-existing-test-app/ && printf preserved > /data/volume-sentinel && chown -R 472:0 /data'

# 永続volumeとは別pathの必須artifactを先に検査する。
docker run --rm --entrypoint sh --user 0:0 --volume "${volume}:/var/lib/grafana" "${image}" -eu -c '
  root=/usr/share/grafana/plugins/sbintuitions-monitor-app
  test ! -e /var/lib/grafana/plugins/sbintuitions-monitor-app/plugin.json
  test -s "${root}/plugin.json"
  test -s "${root}/module.js"
  test -s "${root}/module.js.map"
  test -s "${root}/module.js.LICENSE.txt"
  test -s "${root}/img/logo.svg"
  test -x "${root}/gpx_sbintuitions-monitor-app_linux_amd64" || \
    test -x "${root}/gpx_sbintuitions-monitor-app_linux_arm64"
  test "$(cat /var/lib/grafana/volume-sentinel)" = preserved
'

docker run --detach --name "${container}" \
  --publish 127.0.0.1::3000 \
  --env GF_SECURITY_ADMIN_PASSWORD="${password}" \
  --env GF_AUTH_ANONYMOUS_ENABLED=false \
  --env SARASHINA_API_KEY=image-volume-test-only \
  --env GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=sbintuitions-monitor-app,sarashina-existing-test-app \
  --volume "${volume}:/var/lib/grafana" \
  --volume "${provisioning_root}:/etc/grafana/provisioning:ro" \
  "${image}" >/dev/null

ready=false
i=0
while [ "${i}" -lt 60 ]; do
  binding="$(docker port "${container}" 3000/tcp 2>/dev/null || true)"
  port="${binding##*:}"
  if [ -n "${port}" ] && [ "${port}" != "${binding}" ] && \
      curl --fail --silent --show-error "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1; then
    ready=true
    break
  fi
  if [ "$(docker inspect --format '{{.State.Running}}' "${container}")" != true ]; then
    docker logs "${container}" >&2
    exit 1
  fi
  i=$((i + 1))
  sleep 1
done
if [ "${ready}" != true ]; then
  docker logs "${container}" >&2
  echo "Grafana did not become ready" >&2
  exit 1
fi

curl --fail --silent --show-error --user "admin:${password}" \
  "http://127.0.0.1:${port}/api/plugins/sbintuitions-monitor-app/health" | \
  python3 -c 'import json,sys; data=json.load(sys.stdin); assert data.get("status") == "OK", data'
curl --fail --silent --show-error --user "admin:${password}" \
  "http://127.0.0.1:${port}/api/plugins/sbintuitions-monitor-app/resources/health" | \
  python3 -c 'import json,sys; data=json.load(sys.stdin); assert data.get("status") == "ok", data'
docker exec --user 0:0 "${container}" sh -eu -c '
  test -L /var/lib/grafana/plugins/sbintuitions-monitor-app
  test "$(readlink /var/lib/grafana/plugins/sbintuitions-monitor-app)" = /usr/share/grafana/plugins/sbintuitions-monitor-app
  test -s /var/lib/grafana/grafana.db
  test "$(cat /var/lib/grafana/volume-sentinel)" = preserved
  test -s /var/lib/grafana/plugins/sarashina-existing-test-app/plugin.json
'
docker logs "${container}" 2>&1 | grep 'Plugin registered.*sbintuitions-monitor-app' >/dev/null
docker logs "${container}" 2>&1 | grep 'Plugin registered.*sarashina-existing-test-app' >/dev/null

echo "plugin image survived a non-empty /var/lib/grafana volume"
