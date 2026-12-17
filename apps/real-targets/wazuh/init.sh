#!/bin/bash
# One-shot bootstrap for the local Wazuh manager (runs inside the wazuh-manager image as root).
# Creates, once, in the bootstrap volume:
#   - manager.env: random passwords from Wazuh's own password policy (/password-policy.sh)
#   - a local root CA and the two leaf certificates the manager refuses to start without:
#     apid (Server API, port 55000) and remoted (agent listener, port 1517),
#     with the profile documented by wazuh-docker (CA:FALSE, digitalSignature+keyEncipherment,
#     serverAuth, SAN), each file = leaf + root CA, keys 0640 root:wazuh-manager (gid 101).
# Local demo only: the CA key stays in the volume so certificates can be reissued.
set -euo pipefail
B=/bootstrap
C="$B/certs"
WAZUH_GID=101
umask 077
mkdir -p "$C"

if [ ! -s "$B/manager.env" ]; then
  # shellcheck disable=SC1091
  source /password-policy.sh
  {
    echo "WAZUH_INDEXER_MANAGER_PASSWORD=$(common_passwordGenerate)"
    echo "WAZUH_MANAGER_API_PASSWORD=$(common_passwordGenerate)"
    echo "WAZUH_MANAGER_WUI_PASSWORD=$(common_passwordGenerate)"
  } > "$B/manager.env"
  echo "init: generated manager credentials"
fi

if [ ! -s "$C/root-ca.pem" ]; then
  openssl req -x509 -newkey rsa:3072 -nodes -days 825 -sha256 \
    -subj "/O=Facet local demo/CN=Facet local Wazuh root CA" \
    -keyout "$B/root-ca.key" -out "$C/root-ca.pem" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
  echo "init: created local root CA"
fi

issue() { # name san
  local name=$1 san=$2
  [ -s "$C/$name.pem" ] && return 0
  openssl req -new -newkey rsa:3072 -nodes -subj "/O=Facet local demo/CN=wazuh-manager" \
    -keyout "$C/$name-key.pem" -out "$B/$name.csr" 2>/dev/null
  openssl x509 -req -in "$B/$name.csr" -CA "$C/root-ca.pem" -CAkey "$B/root-ca.key" -CAcreateserial \
    -days 398 -sha256 -out "$B/$name.leaf.pem" -extfile <(printf '%s\n' \
      "basicConstraints=critical,CA:FALSE" \
      "keyUsage=critical,digitalSignature,keyEncipherment" \
      "extendedKeyUsage=serverAuth" \
      "subjectAltName=$san") 2>/dev/null
  cat "$B/$name.leaf.pem" "$C/root-ca.pem" > "$C/$name.pem"
  rm -f "$B/$name.csr" "$B/$name.leaf.pem"
  echo "init: issued $name certificate ($san)"
}
issue apid "DNS:wazuh-manager,DNS:wazuh.manager,DNS:localhost,IP:127.0.0.1,IP:::1"
issue remoted "DNS:wazuh-manager,DNS:wazuh.manager,DNS:localhost,IP:127.0.0.1"

cp "$C/root-ca.pem" "$C/indexer-ca.pem"
mkdir -p "$B/ca" && cp "$C/root-ca.pem" "$B/ca/root-ca.pem" && chmod 0700 "$B/ca" && chmod 0600 "$B/ca/root-ca.pem"
chown -R 0:"$WAZUH_GID" "$C"
chmod 0750 "$C"
chmod 0640 "$C"/*.pem
chmod 0600 "$B/manager.env" "$B/root-ca.key"
echo "init: done"
