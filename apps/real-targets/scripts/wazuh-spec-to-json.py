#!/usr/bin/env python3
"""Derive specs/wazuh-5.0.0.json from the verbatim specs/wazuh-5.0.0.yaml.

Wazuh's published spec is not valid YAML 1.2: multi-line double-quoted strings continue at the
parent key's indentation, which strict parsers (yaml, js-yaml 5) reject with 121 errors. PyYAML,
the parser Wazuh's own API server loads it with, accepts it. So the JSON is produced with PyYAML,
and Facet reads the JSON. Usage: python3 -I apps/real-targets/scripts/wazuh-spec-to-json.py
"""
import hashlib
import json
import pathlib
import sys

import yaml

root = pathlib.Path(__file__).resolve().parents[3] / "specs"
src = root / "wazuh-5.0.0.yaml"
raw = src.read_bytes()


class Loader(yaml.SafeLoader):
    """SafeLoader that keeps YAML 1.1 timestamps as the strings written in the file (JSON has no dates)."""


Loader.yaml_implicit_resolvers = {
    k: [(tag, rx) for tag, rx in v if tag != "tag:yaml.org,2002:timestamp"]
    for k, v in yaml.SafeLoader.yaml_implicit_resolvers.items()
}
spec = yaml.load(raw, Loader=Loader)  # noqa: S506 - SafeLoader subclass
spec.setdefault("info", {})["x-facet-derived-from"] = {
    "file": "specs/wazuh-5.0.0.yaml",
    "sha256": hashlib.sha256(raw).hexdigest(),
    "parser": f"PyYAML {yaml.__version__}",
}
(root / "wazuh-5.0.0.json").write_text(json.dumps(spec, indent=1, ensure_ascii=False) + "\n")
print(f"wrote specs/wazuh-5.0.0.json ({len(spec['paths'])} paths)", file=sys.stderr)
