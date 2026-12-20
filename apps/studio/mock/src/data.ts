// Demo model for the Studio mock-ups. Names and rules follow config/manifests/halvard/*.json and
// config/mappings/halvard/mapping.json. Hosts, alerts and users come from the Halvard seed (seed.json).
// Usage counts (embeds, uses in 30 days) are sample numbers: gateway telemetry for them arrives with M7b.
import seedJson from './seed.json';
import realJson from './real.json';

export interface Host { id: string; hostname: string; os: string; owner: string; risk_score: number; ip: string; status: string; last_seen: string; agent_version: string; tags: string[]; alerts: number }
export interface Alert { id: string; severity: string; title: string; technique: string; hostname: string; created_at: string; description: string }
export interface User { id: string; display_name: string; email: string; department: string; active_sessions: number; last_login: string }
export interface Org { org: { id: string; name: string; domain: string }; hostCount: number; hosts: Host[]; alerts: Alert[]; openAlerts: number; users: User[]; userCount: number }
export const SEED = seedJson as unknown as Record<'acme-bank' | 'borealis-cu', Org>;
export const NOW = Date.parse('2026-12-21T09:30:00Z');

export const vendor = { name: 'Halvard Security', initial: 'H' };

export interface Agent { id: string; name: string; ip: string | null; status: string; group: string[] | null; os: string | null; version: string | null }
export interface Finding { id: number; title: string; severity: string; cwe: number | null; active: boolean; verified: boolean; date: string; file_path: string | null }
export const REAL = realJson as unknown as { wazuh: { agents: Agent[]; total: number }; defectdojo: { findings: Finding[]; count: number; products: string[] } };

/** Every API connected to this Studio. Wazuh and DefectDojo are real open-source products, run locally and read live. */
export const SOURCES = [
  { id: 'defectdojo', name: 'DefectDojo', version: '3.6.100', real: true, what: 'Open-source vulnerability management', spec: 'OpenAPI 3.0.3, served by the app', operations: 371, components: 'None: Facet’s own elements, in DefectDojo’s colours', elements: ['Findings table', 'Findings by severity'], data: '33 findings on 2 Acme Bank products', limit: '500 requests a minute, measured', url: 'http://127.0.0.1:8080/api/v2/oa3/schema/' },
  { id: 'wazuh', name: 'Wazuh', version: '5.0.0', real: true, what: 'Open-source security platform (server API)', spec: 'OpenAPI 3.0.0, published', operations: 100, components: 'None: Facet’s own elements', elements: ['Agents table', 'Agent status'], data: '22 agents in 3 groups', limit: '300 requests a minute, published', url: 'https://127.0.0.1:55000/' },
  { id: 'halvard', name: 'Halvard Security', version: '1.0.0', real: false, what: 'Fictional EDR vendor that brings its own React components', spec: 'OpenAPI 3.1', operations: 12, components: '4 React components: HostsTable, AlertFeed, RiskCard, ActionButton', elements: ['Hosts table', 'Alert feed', 'Risk card', 'People', 'Patch queue'], data: '190 hosts, 492 alerts, 2 customer organisations', limit: '600 requests a minute, published', url: 'http://127.0.0.1:4200/openapi.json' },
];
export const me = { name: 'Lena Ortiz', role: 'Product manager', email: 'lena.ortiz@halvard.example' };

export const sources = {
  api: { name: 'Halvard Security API', version: '1.0.0', kind: 'OpenAPI 3.1', url: 'http://127.0.0.1:4200/openapi.json', operations: 12, resources: ['Hosts', 'Alerts', 'Vulnerabilities', 'Users'], actions: ['Isolate host', 'Release host', 'Resolve alert', 'Revoke sessions'] },
  library: { name: '@facet-app/demo-vendor-ui', version: '0.0.0', kind: 'React components', components: ['HostsTable', 'AlertFeed', 'RiskCard', 'ActionButton'] },
};

export type Level = 0 | 1 | 2 | 3;
export const LEVELS: { id: Level; label: string; short: string; help: string }[] = [
  { id: 0, label: 'Hidden', short: 'Hidden', help: 'Not shown. The element says it is not available.' },
  { id: 1, label: 'View', short: 'View', help: 'Can see the data, with no actions.' },
  { id: 2, label: 'Act with approval', short: 'Approval', help: 'Can request actions. A SOC lead approves each one.' },
  { id: 3, label: 'Act', short: 'Act', help: 'Can run actions directly.' },
];

export interface Binding { shows: string; from: string; conf: number; transform?: string; review?: boolean }
export interface ElementDef {
  id: string; name: string; description: string; data: string; endpoint: string; component: string; library: 'vendor' | 'facet';
  version: string; status: 'live' | 'review' | 'held'; bindings: Binding[]; actions: { label: string; kind: string; reversible: boolean; policy: string }[];
  purpose: string; context: string; tag: string; react: string; mcp: string; capability: string;
}

export const ELEMENTS: ElementDef[] = [
  {
    id: 'hosts', name: 'Hosts table', description: 'Every device with its risk and status, with Isolate and Release.', data: 'Hosts', endpoint: 'GET /hosts', component: 'HostsTable', library: 'vendor',
    version: '1.0.0', status: 'live', tag: 'halvard-hosts', react: 'HalvardHosts', mcp: 'halvard_hosts', capability: 'fleet',
    purpose: 'See every device running the Halvard agent, how risky it is, and whether it is contained.',
    context: 'Each host is a device running the Halvard agent. The risk score (0 to 100) combines open alerts, unpatched vulnerabilities and exposure. A host is online or isolated: network-contained, with only the connection to Halvard allowed.',
    bindings: [
      { shows: 'Device name', from: 'Hostname', conf: 0.99 }, { shows: 'Platform', from: 'OS', conf: 1 }, { shows: 'Assignee', from: 'Owner', conf: 1 },
      { shows: 'Risk, 0 to 100', from: 'Risk score', conf: 0.99 }, { shows: 'Network address', from: 'IP', conf: 0.99 },
      { shows: 'State', from: 'Status', conf: 1, transform: 'isolated → contained, online → active' }, { shows: 'Last check-in', from: 'Last seen', conf: 1, transform: 'date, normalised' },
      { shows: 'Row key', from: 'ID', conf: 1 }, { shows: 'Contain button', from: 'Isolate host', conf: 0.86 }, { shows: 'Release button', from: 'Release host', conf: 0.76 },
    ],
    actions: [
      { label: 'Isolate host', kind: 'Destructive', reversible: true, policy: 'Needs a SOC lead to approve' },
      { label: 'Release host', kind: 'Restores access', reversible: true, policy: 'Needs a SOC lead to approve' },
    ],
  },
  {
    id: 'alerts', name: 'Alert feed', description: 'Newest detections with severity and MITRE technique, with Resolve.', data: 'Alerts', endpoint: 'GET /alerts', component: 'AlertFeed', library: 'vendor',
    version: '1.0.0', status: 'review', tag: 'halvard-alerts', react: 'HalvardAlerts', mcp: 'halvard_alerts', capability: 'triage',
    purpose: 'Review the detections Halvard raised on your hosts and close the ones you have triaged.',
    context: 'Alerts come from the Halvard agent. Alert text is shown as plain text, never markup, and is never fed back into an AI prompt that can act.',
    bindings: [
      { shows: 'Urgency, sev1 to sev5', from: 'Severity', conf: 0.85, transform: 'critical → sev1 … informational → sev5' }, { shows: 'One-line summary', from: 'Title', conf: 1 },
      { shows: 'MITRE technique', from: 'Technique', conf: 0.83 }, { shows: 'Affected device', from: 'Hostname', conf: 1 }, { shows: 'Raised at', from: 'Created at', conf: 0.92, transform: 'date, normalised' },
      { shows: 'Details', from: 'Description', conf: 1 }, { shows: 'Still open?', from: 'Status', conf: 0.92, transform: 'open → true' }, { shows: 'Item key', from: 'ID', conf: 1 },
      { shows: 'Acknowledge button', from: 'Resolve alert', conf: 0.55, review: true },
    ],
    actions: [{ label: 'Resolve alert', kind: 'Write', reversible: false, policy: 'Allowed for analysts, SOC leads and partners' }],
  },
  {
    id: 'risk', name: 'Risk card', description: 'One device’s risk score at a glance.', data: 'Hosts (one record)', endpoint: 'GET /hosts/{id}', component: 'RiskCard', library: 'vendor',
    version: '1.0.0', status: 'review', tag: 'halvard-risk-card', react: 'HalvardRiskCard', mcp: 'halvard_risk_card', capability: 'fleet',
    purpose: 'Show how risky one device is, for dashboards and AI assistant answers.', context: 'Same data and rules as Hosts table, one record at a time.',
    bindings: [{ shows: 'Device name', from: 'Hostname', conf: 0.8 }, { shows: 'Score', from: 'Risk score', conf: 1 }, { shows: 'Caption under the name', from: 'OS', conf: 0.37, review: true }],
    actions: [],
  },
  {
    id: 'people', name: 'People', description: 'Monitored accounts and sessions, with Revoke sessions.', data: 'Users', endpoint: 'GET /users', component: 'Facet table', library: 'facet',
    version: '1.0.0', status: 'live', tag: 'halvard-people', react: 'HalvardPeople', mcp: '(not offered in AI assistants)', capability: 'accounts',
    purpose: 'See the people whose sign-ins Halvard monitors and end a compromised account’s sessions.', context: 'Personal data. Customer staff only, never inside AI assistants, masked for auditors.',
    bindings: [], actions: [{ label: 'Revoke sessions', kind: 'Destructive', reversible: false, policy: 'SOC leads, with approval, Mon to Fri 06:00 to 22:00 London' }],
  },
  {
    id: 'vulns', name: 'Patch queue', description: 'Known vulnerabilities, worst first, and whether a fix exists.', data: 'Vulnerabilities', endpoint: 'GET /vulnerabilities', component: 'Facet table', library: 'facet',
    version: '1.0.0', status: 'live', tag: 'halvard-patch-queue', react: 'HalvardPatchQueue', mcp: 'halvard_patch_queue', capability: 'patch',
    purpose: 'See known vulnerabilities in software on your hosts, worst first, and whether a fix exists.', context: 'Partners see which hosts need patching, not the exploitable package details.',
    bindings: [], actions: [],
  },
];

export interface Capability { id: string; name: string; element: string; actions: string[]; destructive: boolean }
export const CAPABILITIES: Capability[] = [
  { id: 'fleet', name: 'See the fleet', element: 'Hosts table, Risk card', actions: [], destructive: false },
  { id: 'contain', name: 'Contain a host', element: 'Isolate and Release', actions: ['Isolate host', 'Release host'], destructive: true },
  { id: 'triage', name: 'Triage alerts', element: 'Alert feed, Resolve', actions: ['Resolve alert'], destructive: false },
  { id: 'patch', name: 'Patch queue', element: 'Patch queue', actions: [], destructive: false },
  { id: 'accounts', name: 'Respond to account compromise', element: 'People, Revoke sessions', actions: ['Revoke sessions'], destructive: true },
];

export interface Column { id: string; group: 'Plans' | 'Roles' | 'Accounts'; name: string; plan?: string }
export const COLUMNS: Column[] = [
  { id: 'standard', group: 'Plans', name: 'Standard' }, { id: 'enterprise', group: 'Plans', name: 'Enterprise' },
  { id: 'analyst', group: 'Roles', name: 'Analyst' }, { id: 'soc-lead', group: 'Roles', name: 'SOC lead' }, { id: 'mssp-partner', group: 'Roles', name: 'MSSP partner' }, { id: 'auditor', group: 'Roles', name: 'Auditor' },
  { id: 'acme-bank', group: 'Accounts', name: 'Acme Bank', plan: 'enterprise' }, { id: 'borealis-cu', group: 'Accounts', name: 'Borealis CU', plan: 'standard' },
];
export const ACCOUNTS = [
  { id: 'acme-bank' as const, name: 'Acme Bank', plan: 'enterprise', people: 38 },
  { id: 'borealis-cu' as const, name: 'Borealis Credit Union', plan: 'standard', people: 9 },
];
export const ROLES: Record<string, string> = { analyst: 'Analyst', 'soc-lead': 'SOC lead', 'mssp-partner': 'MSSP partner', auditor: 'Auditor' };
export const PEOPLE = [
  { id: 'ana', name: 'Ana', role: 'analyst', account: 'acme-bank' as const, color: 'bg-sky-500' },
  { id: 'sam', name: 'Sam', role: 'soc-lead', account: 'acme-bank' as const, color: 'bg-indigo-500' },
  { id: 'max', name: 'Max', role: 'mssp-partner', account: 'acme-bank' as const, color: 'bg-amber-500' },
  { id: 'bea', name: 'Bea', role: 'soc-lead', account: 'borealis-cu' as const, color: 'bg-emerald-500' },
];

export type Exposure = Record<string, Record<string, Level | null>>;
// "Contain a host" starts on Standard with approval, so the demo can move it to Enterprise only.
export const EXPOSURE: Exposure = {
  fleet: { standard: 1, enterprise: 1, analyst: 1, 'soc-lead': 1, 'mssp-partner': 1, auditor: 1, 'acme-bank': null, 'borealis-cu': null },
  contain: { standard: 2, enterprise: 2, analyst: 2, 'soc-lead': 2, 'mssp-partner': 2, auditor: 0, 'acme-bank': null, 'borealis-cu': null },
  triage: { standard: 3, enterprise: 3, analyst: 3, 'soc-lead': 3, 'mssp-partner': 3, auditor: 1, 'acme-bank': null, 'borealis-cu': null },
  patch: { standard: 1, enterprise: 1, analyst: 1, 'soc-lead': 1, 'mssp-partner': 1, auditor: 1, 'acme-bank': null, 'borealis-cu': null },
  accounts: { standard: 2, enterprise: 2, analyst: 1, 'soc-lead': 2, 'mssp-partner': 0, auditor: 1, 'acme-bank': null, 'borealis-cu': null },
};

export const RULES: Record<string, { text: string; why: string }[]> = {
  fleet: [
    { text: 'Mask device owners for MSSP partners', why: 'Partners work incidents but do not see who owns a device.' },
    { text: 'Leave out tier-0 hosts for MSSP partners', why: 'Domain controllers stay with the customer’s own SOC.' },
    { text: 'Standard plan shows up to 25 hosts per view', why: 'Plan limit.' },
    { text: 'Export to CSV for Enterprise SOC leads only', why: 'Export is off unless a rule allows it.' },
  ],
  contain: [{ text: 'Isolate and Release need a SOC lead to approve', why: 'Isolating cuts all network traffic except to Halvard. Reversible.' }],
  triage: [{ text: 'Standard plan shows up to 50 alerts per view', why: 'Plan limit.' }],
  patch: [{ text: 'Hide package and version details from MSSP partners', why: 'Partners see which hosts need patching, not exploit details.' }],
  accounts: [
    { text: 'Only the customer’s own staff see people', why: 'People data stays with the customer.' },
    { text: 'Never shown inside AI assistants', why: 'Employee data stays out of AI assistants.' },
    { text: 'Revoke only Mon to Fri, 06:00 to 22:00 London', why: 'While the service desk is staffed.' },
  ],
};

export const USAGE: Record<string, Record<string, { embeds: number; uses: number; pending?: number }>> = {
  fleet: { 'acme-bank': { embeds: 6, uses: 18420 }, 'borealis-cu': { embeds: 3, uses: 2210 } },
  contain: { 'acme-bank': { embeds: 4, uses: 61, pending: 1 }, 'borealis-cu': { embeds: 2, uses: 14, pending: 1 } },
  triage: { 'acme-bank': { embeds: 6, uses: 9302 }, 'borealis-cu': { embeds: 3, uses: 1188 } },
  patch: { 'acme-bank': { embeds: 4, uses: 4120 }, 'borealis-cu': { embeds: 1, uses: 390 } },
  accounts: { 'acme-bank': { embeds: 1, uses: 702 }, 'borealis-cu': { embeds: 1, uses: 88 } },
};

export const CONNECT_STEPS = [
  { label: 'Read the API spec', result: '12 operations, OpenAPI 3.1' },
  { label: 'Find resources and actions', result: '4 resources, 4 actions' },
  { label: 'Read component contracts', result: 'HostsTable, AlertFeed, RiskCard, ActionButton' },
  { label: 'Bind API fields to component props', result: '22 bindings, 20 confident, 2 for you' },
  { label: 'Generate elements', result: '5 elements, 3 on your components, 2 on Facet’s' },
  { label: 'Watch both for changes', result: 'Every 15 minutes and on webhook' },
];

export interface ReviewItem { id: string; element: string; kind: 'binding' | 'change'; title: string; why: string; conf?: number; options: string[] }
export const REVIEW: ReviewItem[] = [
  { id: 'ack', element: 'alerts', kind: 'binding', title: 'Should the Acknowledge button resolve the alert?', why: 'Resolve is the only action on an alert, but the words differ: the component says “acknowledge”, the API says “resolve”.', conf: 0.55, options: ['Resolve alert', 'Leave the button off'] },
  { id: 'caption', element: 'risk', kind: 'binding', title: 'What goes under the device name on the Risk card?', why: 'The component asks for “optional context, e.g. the operating system”. Only the description matches, weakly.', conf: 0.37, options: ['OS', 'Owner', 'IP', 'Leave empty'] },
  { id: 'sync', element: 'alerts', kind: 'change', title: 'Halvard’s next API release drops the severity “informational”', why: 'Alert feed shows it as “Info”. Until you confirm, every embed keeps Alert feed 1.0.0.', options: ['Confirm and publish 1.1.0', 'Keep serving 1.0.0'] },
];

export interface AuditEntry { t: string; who: string; detail: string; what: string; rule: string; decision: 'allow' | 'deny' | 'mask' | 'approval'; kind: 'action' | 'render' | 'studio'; fresh?: boolean }
export const AUDIT: AuditEntry[] = [
  { t: '09:24', who: 'Sam', detail: 'SOC lead, Acme Bank', what: 'approved Isolate host on acme-ws-0200', rule: 'halvard.hosts@1.0.0#isolateHost', decision: 'allow', kind: 'action' },
  { t: '09:22', who: 'Ana', detail: 'Analyst, Acme Bank', what: 'requested Isolate host on acme-ws-0200', rule: 'halvard.hosts@1.0.0#isolateHost', decision: 'approval', kind: 'action' },
  { t: '09:19', who: 'Max', detail: 'MSSP partner, Acme Bank', what: 'viewed Hosts table with owners masked and 2 tier-0 hosts left out', rule: 'partners-no-pii, partners-no-tier-0', decision: 'mask', kind: 'render' },
  { t: '09:17', who: 'Sam', detail: 'SOC lead, Acme Bank', what: 'was refused People inside an AI assistant', rule: 'halvard.users@1.0.0#no-ai-assistants', decision: 'deny', kind: 'render' },
  { t: '09:12', who: 'Bea', detail: 'SOC lead, Borealis CU', what: 'viewed Hosts table, 25 of 40 rows (plan limit)', rule: 'standard-plan-rows', decision: 'mask', kind: 'render' },
  { t: '09:05', who: 'Ana', detail: 'Analyst, Acme Bank', what: 'resolved the alert “Kerberoasting activity detected”', rule: 'halvard.alerts@1.0.0#resolveAlert', decision: 'allow', kind: 'action' },
  { t: '08:58', who: 'Max', detail: 'MSSP partner, Acme Bank', what: 'tried Revoke sessions', rule: 'halvard.users@1.0.0#customer-staff-only', decision: 'deny', kind: 'action' },
  { t: '08:40', who: 'Facet sync', detail: 'automatic', what: 'held Alert feed at 1.0.0: severity “informational” removed upstream', rule: 'sync:review-required', decision: 'approval', kind: 'studio' },
  { t: 'Dec 17', who: 'Theo Brandt', detail: 'Developer, Halvard', what: 'connected Halvard Security API 1.0.0 and @facet-app/demo-vendor-ui', rule: 'studio:connect', decision: 'allow', kind: 'studio' },
];
export const AUDIT_TOTAL = 1284;
