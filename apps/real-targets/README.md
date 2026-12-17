# real-targets

Real open-source security tools, run locally as Facet upstreams: **Wazuh 5.0.0** (server API only)
and **DefectDojo 3.6.100**. Named factually; no partnership is implied. Facts, limits and their
sources: [`docs/upstreams.md`](../../docs/upstreams.md).

Optional and heavy (about 3 GB of images, 2 GB of memory), so they sit behind the `real` compose
profile and are never started by a plain `docker compose up`. CI does not run them: it tests against
the stored specs and recordings in `specs/`.

```bash
pnpm --filter @facet-app/real-targets stack:up       # docker compose --profile real up -d --wait (repo root compose)
pnpm --filter @facet-app/real-targets seed           # fictional Acme Bank data; idempotent
pnpm --filter @facet-app/real-targets record         # refresh specs/recordings/
pnpm --filter @facet-app/real-targets stack:down
```

If the Wazuh manager fails with `setrlimit`, the host caps open files lower than 65,536: set
`WAZUH_NOFILE` (for example `WAZUH_NOFILE=20000`).

| What | Where |
|---|---|
| Wazuh API | `https://127.0.0.1:55000` (local CA; user `wazuh`) |
| DefectDojo API and UI | `http://127.0.0.1:8080` (user `admin`) |

No credential is committed or printed. Each install generates its own:
- Wazuh: `wazuh-init` writes the API passwords, a CA and certificates into the `wazuh_bootstrap` volume.
  `docker compose exec -u 0 wazuh-manager grep API_PASSWORD /bootstrap/manager.env`
- DefectDojo: `dd-init` writes its secret key, AES key, database password and admin password into the
  `dd_secrets` volume (replacing the fixed defaults in DefectDojo's own compose file).
  `docker compose exec dd-uwsgi cat /secrets/admin_password`

Local-only scripts:
- `measure:defectdojo`: the load measurement behind DefectDojo's limit (DefectDojo publishes none).
- `evidence:wazuh-rate-limit`: 400 requests without and with Facet's limiter against the real Wazuh;
  writes `evidence/wazuh-rate-limit.json`.
- `scripts/wazuh-spec-to-json.py`: derives `specs/wazuh-5.0.0.json` from the verbatim YAML.
