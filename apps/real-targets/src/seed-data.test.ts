import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HOSTILE_FINDING_IDS,
  WAZUH_AGENT_NAME,
  WAZUH_CONTAINER_AGENTS,
  WAZUH_GROUPS,
  dojoImports,
  genericImportFile,
  wazuhAgents,
} from './seed-data';

// The keys DefectDojo 3.6.100's Generic Findings Import parser accepts
// (dojo/tools/generic/json_parser.py); any other key fails the whole import.
const DOJO_ALLOWED = new Set([
  'title', 'severity', 'description', 'date', 'cwe', 'cve', 'epss_score', 'epss_percentile', 'cvssv3',
  'cvssv3_score', 'cvssv4', 'cvssv4_score', 'mitigation', 'impact', 'steps_to_reproduce',
  'severity_justification', 'references', 'active', 'verified', 'false_p', 'out_of_scope', 'risk_accepted',
  'under_review', 'is_mitigated', 'thread_id', 'mitigated', 'numerical_severity', 'param', 'payload', 'line',
  'file_path', 'component_name', 'component_version', 'static_finding', 'dynamic_finding', 'scanner_confidence',
  'unique_id_from_tool', 'vuln_id_from_tool', 'sast_source_object', 'sast_sink_object', 'sast_source_line',
  'sast_source_file_path', 'nb_occurences', 'publish_date', 'service', 'planned_remediation_date',
  'planned_remediation_version', 'effort_for_fixing', 'tags', 'kev_date', 'known_exploited', 'ransomware_used',
  'fix_available', 'fix_version',
]);

describe('Wazuh seed', () => {
  const agents = wazuhAgents();

  it('has 22 uniquely named agents, two of them real containers', () => {
    expect(agents).toHaveLength(22);
    expect(new Set(agents.map((a) => a.name)).size).toBe(agents.length);
    expect(agents.filter((a) => a.kind === 'container')).toEqual(WAZUH_CONTAINER_AGENTS);
  });

  it('uses names the Wazuh API accepts and known groups only', () => {
    for (const a of agents) {
      expect(a.name).toMatch(WAZUH_AGENT_NAME);
      expect(WAZUH_GROUPS).toContain(a.group);
    }
  });

  it('uses fictional Acme names only', () => {
    for (const a of agents) expect(a.name.startsWith('acme-')).toBe(true);
  });

  it('matches the agent containers in compose.yaml', () => {
    const compose = readFileSync(join(import.meta.dirname, '..', 'compose.yaml'), 'utf8');
    for (const a of WAZUH_CONTAINER_AGENTS) expect(compose).toContain(`WAZUH_AGENT_NAME: ${a.name}`);
  });
});

describe('DefectDojo seed', () => {
  const imports = dojoImports();
  const findings = imports.flatMap((i) => i.findings);

  it('is deterministic', () => {
    expect(dojoImports()).toEqual(imports);
  });

  it('only uses keys the Generic Findings Import parser allows', () => {
    for (const f of findings) {
      for (const key of Object.keys(f)) expect(DOJO_ALLOWED.has(key), key).toBe(true);
    }
  });

  it('has unique tool ids and a spread of severities', () => {
    expect(new Set(findings.map((f) => f.unique_id_from_tool)).size).toBe(findings.length);
    expect(new Set(findings.map((f) => f.severity))).toEqual(new Set(['Critical', 'High', 'Medium', 'Low', 'Info']));
    expect(findings.length).toBe(33);
  });

  it('includes the hostile findings once, in the first product', () => {
    const first = imports[0]?.findings ?? [];
    for (const id of Object.values(HOSTILE_FINDING_IDS)) {
      expect(first.filter((f) => f.unique_id_from_tool === id)).toHaveLength(1);
    }
    expect(first.some((f) => f.title.includes('<img'))).toBe(true);
  });

  it('serialises to the import format', () => {
    const parsed = JSON.parse(genericImportFile(findings)) as { findings: unknown[] };
    expect(parsed.findings).toHaveLength(findings.length);
  });

  it('uses dates in a fixed past window', () => {
    for (const f of findings) expect(f.date).toMatch(/^2026-11-\d\d$/);
  });
});
