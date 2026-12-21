Put two files here before starting Cordon:

- `manifest.yaml`: which screens Cordon serves, who sees which field, and the rules on each action.
  `config/manifest.billing.yaml` in the repository shows the format.
- `openapi.yaml`: your backend's OpenAPI file, so Cordon maps its operations and checks the manifest
  against it.

This folder is mounted read-only into the proxy at `/config`.
