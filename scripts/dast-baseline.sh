#!/usr/bin/env bash
# DAST baseline: passive OWASP ZAP scan of every HTTP service. Used by CI and locally.
# Assumes services are already listening on 127.0.0.1 (see `pnpm start:servers`).
set -euo pipefail
ZAP_IMAGE="${ZAP_IMAGE:-ghcr.io/zaproxy/zaproxy@sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c}"
TARGETS=(
  "http://127.0.0.1:4000/healthz"
  "http://127.0.0.1:4100/healthz"
  "http://127.0.0.1:4200/healthz"
  "http://127.0.0.1:4200/openapi.json"
  "http://127.0.0.1:4200/hosts"
)
mkdir -p zap-report && chmod 777 zap-report
status=0
for t in "${TARGETS[@]}"; do
  name=$(echo "$t" | sed -E 's#https?://[^:]+:([0-9]+)/?([^?]*).*#\1-\2#; s#[^A-Za-z0-9-]#_#g')
  echo "::group::ZAP baseline $t"
  docker run --rm --network host -v "$PWD/.zap:/zap/wrk/cfg:ro" -v "$PWD/zap-report:/zap/wrk:rw" \
    "$ZAP_IMAGE" zap-baseline.py -t "$t" -c cfg/rules.tsv -r "zap-$name.html" -I || status=$?
  echo "::endgroup::"
  # -I: warnings do not fail; FAIL-level rules (rules.tsv) still return exit code 1.
  if [ "$status" -eq 1 ]; then echo "ZAP FAIL-level finding on $t"; exit 1; fi
  status=0
done
echo "DAST baseline OK"
