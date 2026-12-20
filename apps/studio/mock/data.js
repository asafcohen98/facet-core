// Studio model for the mocks: capabilities, audiences, exposure, field rules, mapping review and audit.
// Names, rules and numbers follow config/manifests/halvard/*.json and config/mappings/halvard/mapping.json.
// Usage counts (embeds, uses in 30 days) are sample numbers: gateway telemetry for them arrives in M7b.
window.MODEL = {
  vendor: { name: 'Halvard Security', spec: 'Halvard Security API 1.0.0', library: '@facet-app/demo-vendor-ui 0.0.0' },
  me: { name: 'Lena Ortiz', role: 'Product manager', initials: 'LO' },

  levels: [
    { id: 0, key: 'hidden', label: 'Hidden', short: 'Hidden', help: 'Not shown at all. The element renders "not available".' },
    { id: 1, key: 'view', label: 'View', short: 'View', help: 'Can see the data. No actions.' },
    { id: 2, key: 'approval', label: 'Act with approval', short: 'Approval', help: 'Can request actions. A SOC lead approves each one.' },
    { id: 3, key: 'act', label: 'Act', short: 'Act', help: 'Can run actions directly, under the action policy.' },
  ],

  plans: [
    { id: 'standard', name: 'Standard', accounts: ['borealis-cu'] },
    { id: 'enterprise', name: 'Enterprise', accounts: ['acme-bank'] },
  ],
  roles: [
    { id: 'analyst', name: 'Analyst' },
    { id: 'soc-lead', name: 'SOC lead' },
    { id: 'mssp-partner', name: 'MSSP partner' },
    { id: 'auditor', name: 'Auditor' },
  ],
  accounts: [
    { id: 'acme-bank', name: 'Acme Bank', plan: 'enterprise', people: 38 },
    { id: 'borealis-cu', name: 'Borealis Credit Union', plan: 'standard', people: 9 },
  ],

  people: [
    { id: 'ana', name: 'Ana', role: 'analyst', account: 'acme-bank' },
    { id: 'sam', name: 'Sam', role: 'soc-lead', account: 'acme-bank' },
    { id: 'max', name: 'Max', role: 'mssp-partner', account: 'acme-bank' },
    { id: 'bea', name: 'Bea', role: 'soc-lead', account: 'borealis-cu' },
  ],

  capabilities: [
    {
      id: 'fleet', name: 'See your fleet', element: 'Hosts', manifest: 'halvard.hosts@1.0.0', components: ['HostsTable', 'RiskCard'],
      purpose: 'See every device running the Halvard agent, how risky it is, and whether it is contained.',
      chips: ['Touches personal data'], actions: [],
      ops: ['GET /hosts', 'GET /hosts/{id}'],
    },
    {
      id: 'contain', name: 'Contain a host', element: 'Hosts', manifest: 'halvard.hosts@1.0.0', components: ['HostsTable', 'ActionButton'],
      purpose: 'Cut a compromised host off the network while keeping it manageable from Halvard, and release it once it is clean.',
      chips: ['Destructive', 'Reversible'], actions: ['Isolate host', 'Release host'],
      ops: ['POST /hosts/{id}/isolate', 'POST /hosts/{id}/release'],
    },
    {
      id: 'triage', name: 'Triage alerts', element: 'Alerts', manifest: 'halvard.alerts@1.0.0', components: ['AlertFeed'],
      purpose: 'Review the detections Halvard raised on your hosts and close the ones you have triaged.',
      chips: [], actions: ['Resolve alert'],
      ops: ['GET /alerts', 'GET /alerts/{id}', 'POST /alerts/{id}/resolve'],
    },
    {
      id: 'patch', name: 'Patch queue', element: 'Vulnerabilities', manifest: 'halvard.vulnerabilities@1.0.0', components: ['neutral table'],
      purpose: 'See known vulnerabilities in software on your hosts, worst first, and whether a fix exists.',
      chips: [], actions: [],
      ops: ['GET /vulnerabilities', 'GET /vulnerabilities/{id}'],
    },
    {
      id: 'accounts', name: 'Respond to account compromise', element: 'Users', manifest: 'halvard.users@1.0.0', components: ['neutral table', 'ActionButton'],
      purpose: 'See the people whose sign-ins Halvard monitors and end a compromised account\u2019s sessions.',
      chips: ['Destructive', 'Touches personal data', 'Never in AI assistants'], actions: ['Revoke sessions'],
      ops: ['GET /users', 'GET /users/{id}', 'POST /users/{id}/revoke-sessions'],
    },
  ],

  // Live exposure: [capability][column] = level; null on an account = inherits its plan.
  // "Contain a host" starts on Standard with approval, so the investor demo can move it to Enterprise only.
  exposure: {
    fleet:    { standard: 1, enterprise: 1, analyst: 1, 'soc-lead': 1, 'mssp-partner': 1, auditor: 1, 'acme-bank': null, 'borealis-cu': null },
    contain:  { standard: 2, enterprise: 2, analyst: 2, 'soc-lead': 2, 'mssp-partner': 2, auditor: 0, 'acme-bank': null, 'borealis-cu': null },
    triage:   { standard: 3, enterprise: 3, analyst: 3, 'soc-lead': 3, 'mssp-partner': 3, auditor: 1, 'acme-bank': null, 'borealis-cu': null },
    patch:    { standard: 1, enterprise: 1, analyst: 1, 'soc-lead': 1, 'mssp-partner': 1, auditor: 1, 'acme-bank': null, 'borealis-cu': null },
    accounts: { standard: 2, enterprise: 2, analyst: 1, 'soc-lead': 2, 'mssp-partner': 0, auditor: 1, 'acme-bank': null, 'borealis-cu': null },
  },

  // Field rules per capability, in words. [[x]] marks the editable words.
  rules: {
    fleet: [
      { id: 'partners-no-pii', text: 'Mask [[device owners]] for [[MSSP partners]]', why: 'MSSP partners work incidents but do not see who owns a device.' },
      { id: 'partners-no-tier-0', text: 'Leave out [[tier-0 hosts]] for [[MSSP partners]]', why: 'Tier-0 hosts (domain controllers) stay with the customer\u2019s own SOC.' },
      { id: 'standard-plan-rows', text: '[[Standard]] plan shows up to [[25 hosts]] per view', why: 'Plan limit.' },
      { id: 'enterprise-leads-export', text: 'Export to CSV: [[Enterprise]] [[SOC leads]] only', why: 'Export is denied unless a rule allows it.' },
    ],
    contain: [
      { id: 'isolateHost', text: 'Isolate and release need a [[SOC lead]] to approve', why: 'Isolating a host cuts all its network traffic except to Halvard. Reversible with Release host.' },
    ],
    triage: [
      { id: 'standard-plan-rows', text: '[[Standard]] plan shows up to [[50 alerts]] per view', why: 'Plan limit.' },
      { id: 'resolveAlert', text: 'Analysts, SOC leads and partners [[resolve alerts directly]]', why: 'Analysts close alerts they have triaged.' },
    ],
    patch: [
      { id: 'partners-no-versions', text: 'Hide [[package and version details]] from [[MSSP partners]]', why: 'Partners see which hosts need patching, not the exploitable package details.' },
    ],
    accounts: [
      { id: 'customer-staff-only', text: 'Only the [[customer\u2019s own staff]] see people', why: 'People data stays with the customer\u2019s own staff.' },
      { id: 'no-ai-assistants', text: 'Never shown in [[AI assistants]]', why: 'Personal data about employees is not shown inside AI assistants.' },
      { id: 'auditors-no-pii', text: 'Mask [[personal details]] for [[auditors]]', why: 'Auditors check controls, not people.' },
      { id: 'revoke-window', text: 'Revoke only [[Mon to Fri, 06:00 to 22:00 London time]]', why: 'While the service desk is staffed.' },
    ],
  },

  // Sample usage over the last 30 days, per capability and account.
  usage: {
    fleet:    { 'acme-bank': { embeds: { web: 3, html: 1, ai: 2 }, uses: 18420 }, 'borealis-cu': { embeds: { web: 1, html: 1, ai: 1 }, uses: 2210 } },
    contain:  { 'acme-bank': { embeds: { web: 2, html: 0, ai: 2 }, uses: 61, pending: 1 }, 'borealis-cu': { embeds: { web: 1, html: 0, ai: 1 }, uses: 14, pending: 1 } },
    triage:   { 'acme-bank': { embeds: { web: 3, html: 1, ai: 2 }, uses: 9302 }, 'borealis-cu': { embeds: { web: 1, html: 1, ai: 1 }, uses: 1188 } },
    patch:    { 'acme-bank': { embeds: { web: 2, html: 1, ai: 1 }, uses: 4120 }, 'borealis-cu': { embeds: { web: 1, html: 0, ai: 0 }, uses: 390 } },
    accounts: { 'acme-bank': { embeds: { web: 1, html: 0, ai: 0 }, uses: 702, pending: 0 }, 'borealis-cu': { embeds: { web: 1, html: 0, ai: 0 }, uses: 88, pending: 0 } },
  },

  connect: {
    steps: [
      { label: 'Read the API spec', result: '12 operations, OpenAPI 3.1' },
      { label: 'Group into resources', result: 'Hosts, Alerts, Vulnerabilities, Users' },
      { label: 'Find actions', result: 'Isolate, Release, Resolve, Revoke sessions' },
      { label: 'Read component contracts', result: 'HostsTable, AlertFeed, RiskCard, ActionButton' },
      { label: 'Propose bindings', result: '22 bindings: 20 confident, 2 for review' },
      { label: 'Draft manifests and capabilities', result: '4 elements, 5 capabilities' },
      { label: 'Watch for contract changes', result: 'Checks every 15 min and on webhook' },
    ],
  },

  // Bindings that the mapper flagged (confidence < 0.6) and the open contract-sync item.
  review: [
    {
      id: 'ack', component: 'AlertFeed', kind: 'event', where: 'the button on each open alert',
      proposal: 'Resolve alert', confidence: 0.55,
      why: 'Resolve is the only action on an alert, but the words differ: the component says "acknowledge", the API says "resolve".',
      options: ['Resolve alert', 'Leave the button off'],
    },
    {
      id: 'caption', component: 'RiskCard', kind: 'field', where: 'the line under the device name',
      proposal: 'OS', confidence: 0.37,
      why: 'The component calls it "optional context under the name, e.g. the operating system". Only the description matches, weakly.',
      options: ['OS', 'Owner', 'IP', 'Leave empty'],
    },
    {
      id: 'sync-informational', component: 'AlertFeed', kind: 'sync',
      title: 'Halvard no longer sends the alert severity "informational"',
      why: 'The next API release removes the value. AlertFeed shows it as "Info". Until you confirm, every embed keeps Alerts 1.0.0.',
      options: ['Confirm: drop "Info"', 'Keep holding 1.0.0'],
    },
  ],
  confident: [
    ['HostsTable', 'Device name', 'Hostname', 0.99], ['HostsTable', 'Operating system', 'OS', 1], ['HostsTable', 'Person responsible', 'Owner', 1],
    ['HostsTable', 'Risk, 0 to 100', 'Risk score', 0.99], ['HostsTable', 'Network address', 'IP', 0.99], ['HostsTable', 'State (contained / active)', 'Status', 1],
    ['HostsTable', 'Last check-in', 'Last seen', 1], ['HostsTable', 'Unique key', 'ID', 1], ['HostsTable', 'Contain button', 'Isolate host', 0.86], ['HostsTable', 'Release button', 'Release host', 0.76],
    ['AlertFeed', 'Urgency (sev1 to sev5)', 'Severity', 0.85], ['AlertFeed', 'One-line summary', 'Title', 1], ['AlertFeed', 'MITRE ATT&CK technique', 'Technique', 0.83],
    ['AlertFeed', 'Affected device', 'Hostname', 1], ['AlertFeed', 'When raised', 'Created at', 0.92], ['AlertFeed', 'Full details (plain text)', 'Description', 1],
    ['AlertFeed', 'Still open?', 'Status', 0.92], ['AlertFeed', 'Unique key', 'ID', 1], ['RiskCard', 'Device name', 'Hostname', 0.8], ['RiskCard', 'Risk score', 'Risk score', 1],
  ],

  audit: [
    { t: '09:24', who: 'Sam', role: 'SOC lead', acct: 'Acme Bank', kind: 'action', verb: 'approved', what: 'Isolate host on acme-ws-0200', rule: 'manifest:halvard.hosts@1.0.0#isolateHost', decision: 'allow' },
    { t: '09:22', who: 'Ana', role: 'Analyst', acct: 'Acme Bank', kind: 'action', verb: 'requested', what: 'Isolate host on acme-ws-0200', rule: 'manifest:halvard.hosts@1.0.0#isolateHost', decision: 'approval' },
    { t: '09:19', who: 'Max', role: 'MSSP partner', acct: 'Acme Bank', kind: 'render', verb: 'viewed', what: 'Hosts: owners masked, 2 tier-0 hosts left out', rule: 'partners-no-pii, partners-no-tier-0', decision: 'mask' },
    { t: '09:17', who: 'Sam', role: 'SOC lead', acct: 'Acme Bank', kind: 'render', verb: 'was refused', what: 'Users inside an AI assistant', rule: 'manifest:halvard.users@1.0.0#no-ai-assistants', decision: 'deny' },
    { t: '09:12', who: 'Bea', role: 'SOC lead', acct: 'Borealis Credit Union', kind: 'render', verb: 'viewed', what: 'Hosts: 25 of 40 shown (plan limit)', rule: 'standard-plan-rows', decision: 'mask' },
    { t: '09:05', who: 'Ana', role: 'Analyst', acct: 'Acme Bank', kind: 'action', verb: 'resolved', what: 'alert "Kerberoasting activity detected"', rule: 'manifest:halvard.alerts@1.0.0#resolveAlert', decision: 'allow' },
    { t: '08:58', who: 'Max', role: 'MSSP partner', acct: 'Acme Bank', kind: 'action', verb: 'tried', what: 'Revoke sessions for a user', rule: 'manifest:halvard.users@1.0.0#customer-staff-only', decision: 'deny' },
    { t: '08:40', who: 'Facet sync', role: 'automatic', acct: 'Halvard', kind: 'studio', verb: 'held', what: 'Alerts at 1.0.0: severity "informational" removed upstream', rule: 'sync:review-required', decision: 'approval' },
    { t: '08:31', who: 'Ana', role: 'Analyst', acct: 'Acme Bank', kind: 'render', verb: 'viewed', what: 'Alerts: 179 open, injected text shown as plain text', rule: 'session:element-granted', decision: 'allow' },
    { t: 'Dec 17', who: 'Theo Brandt', role: 'Developer', acct: 'Halvard', kind: 'studio', verb: 'connected', what: 'Halvard Security API 1.0.0 and @facet-app/demo-vendor-ui', rule: 'studio:connect', decision: 'allow' },
  ],
  auditTotal: 1284,
};
