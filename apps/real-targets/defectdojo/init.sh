#!/bin/sh
# Generates per-install DefectDojo secrets into the dd_secrets volume, once.
# Replaces the defaults committed in DefectDojo's own docker-compose.yml, which must never be used.
# DefectDojo's entrypoints read DD_<NAME>_FILE (see /secret-file-loader.sh in the image).
set -eu
S=/secrets
if [ -f "$S/.done" ]; then echo "dd-init: secrets already exist"; exit 0; fi
umask 077
gen() { python3 -c "import secrets,sys; print(secrets.token_urlsafe(int(sys.argv[1])), end='')" "$1"; }
gen 48 > "$S/secret_key"
# DD_CREDENTIAL_AES_256_KEY must be exactly 32 characters.
python3 -c "import secrets,string; a=string.ascii_letters+string.digits; print(''.join(secrets.choice(a) for _ in range(32)), end='')" > "$S/aes_key"
gen 24 > "$S/db_password"
printf 'postgresql://defectdojo:%s@dd-postgres:5432/defectdojo' "$(cat "$S/db_password")" > "$S/database_url"
gen 24 > "$S/admin_password"
# DefectDojo runs as uid 1001 gid 1337; postgres (alpine) runs as uid 70.
chown 1001:1337 "$S/secret_key" "$S/aes_key" "$S/database_url" "$S/admin_password"
chmod 0400 "$S/secret_key" "$S/aes_key" "$S/database_url" "$S/admin_password"
chown 70:1337 "$S/db_password"
chmod 0440 "$S/db_password"
chmod 0755 "$S"
touch "$S/.done"
echo "dd-init: secrets generated"
