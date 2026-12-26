#!/usr/bin/env bash
# Run in a disposable Linux runner. No application credentials or external API requests.
set -euo pipefail
export APP_ACCESS_KEY
APP_ACCESS_KEY=$(openssl rand -hex 32)
for image in "$@"; do
  echo "Testing $image"
  docker pull "$image" --quiet
  id=$(docker run --detach --network none --memory=512m --cpus=0.1 +    --env APP_ACCESS_KEY --env PORT=8000 "$image")
  trap 'docker rm -f "$id" >/dev/null' EXIT
  docker exec -i "$id" python - <<'PY'
import time, urllib.request, json, os
start = time.monotonic()
for _ in range(60):
    try:
        with urllib.request.urlopen("http://127.0.0.1:8000/healthz", timeout=5) as response:
            assert response.status == 200 and json.load(response)["status"] == "ok"
        break
    except OSError:
        time.sleep(1)
else:
    raise RuntimeError("health probe timed out")
print("healthz OK, seconds", round(time.monotonic()-start,2), "uid",os.getuid())
with urllib.request.urlopen("http://127.0.0.1:8000/login", timeout=10) as response:
    assert response.status == 200 and b'password' in response.read()
print("login OK")
PY
  docker rm -f "$id" >/dev/null
  trap - EXIT
done
