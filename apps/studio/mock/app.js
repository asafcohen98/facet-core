// Facet Studio clickable mocks (M7a). Plain JS, no build, no network. State lives in memory.
{
const M = window.MODEL, S = window.SEED;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// The one HTML sink in the mocks. Every value from data or the seed passes through esc() before it is joined
// into markup; the hostile alert text in the seed renders as text (principle 5). Reference mock, not product code:
// the M7b Studio is React with JSX children and no HTML sinks.
// eslint-disable-next-line no-restricted-syntax
const setHTML = (el, html) => { el.innerHTML = html; }; // nosemgrep
const clone = (o) => JSON.parse(JSON.stringify(o));
const fmt = (n) => n.toLocaleString('en-US');

// ---------- icons (24px stroke) ----------
const P = {
  plug: '<path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  link: '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  hand: '<path d="M9 11V5a1.5 1.5 0 0 1 3 0v6M12 10V4a1.5 1.5 0 0 1 3 0v7M15 10V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-3l-2.5-4.5a1.5 1.5 0 0 1 2.5-1.6L9 15V8a1.5 1.5 0 0 1 3 0"/>',
  minus: '<path d="M6 12h12"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  warn: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.5"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  code: '<path d="m8 8-5 4 5 4M16 8l5 4-5 4"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  app: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3"/>',
  chain: '<path d="M9 7H7a5 5 0 0 0 0 10h2M15 7h2a5 5 0 0 1 0 10h-2M8 12h8"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  package: '<path d="m12 3 8 4v10l-8 4-8-4V7z"/><path d="m4 7 8 4 8-4M12 11v10"/>',
};
const ic = (n, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] ?? ''}</svg>`;
const LV_ICON = ['minus', 'eye', 'hand', 'bolt'];
// The facet glyph: a cut stone whose lit faces show how much of a capability an audience gets.
const FACES = ['M12 2.5 12 12 2.5 12z', 'M12 2.5 21.5 12 12 12z', 'M21.5 12 12 21.5 12 12z', 'M2.5 12 12 12 12 21.5z'];
const gem = (l, inh = false) => `<svg class="gem g${l}${inh ? ' inh' : ''}" viewBox="0 0 24 24" aria-hidden="true"><path class="o" d="M12 2.5 21.5 12 12 21.5 2.5 12z"/>${FACES.slice(0, [0, 2, 3, 4][l]).map((d) => `<path class="f" d="${d}"/>`).join('')}</svg>`;
const lv = (l, label) => `<span class="lv l${l}">${gem(l)}${esc(label ?? M.levels[l].short)}</span>`;
const print = (levels, title) => `<span class="print" role="img" aria-label="${esc(title)}">${levels.map(([l, name]) => `<span title="${esc(name)}: ${M.levels[l].label}" class="lv l${l}">${gem(l)}</span>`).join('')}</span>`;

// ---------- state ----------
const fresh = () => ({
  connected: false, connecting: -1, srcKind: 'url',
  live: clone(M.exposure), draft: clone(M.exposure), pending: [],
  names: {}, tech: false,
  review: {}, choice: { ack: 'Resolve alert', caption: 'OS', 'sync-informational': 'Confirm: drop "Info"' }, showConfident: false,
  expoTab: 'matrix', focus: [1, 0], ruleCap: 'contain',
  person: 'bea', element: 'hosts', mode: 'draft',
  auditFilter: 'all', auditQ: '', audit: clone(M.audit), verified: null, published: 0, previewSeen: false,
});
let st = window.claude?.hot?.data?.st ?? fresh();
window.claude?.hot?.snapshot?.(() => ({ st }));

const ROUTES = [
  { id: 'connect', name: 'Connect', icon: 'plug', key: 'c', who: 'Developer, once' },
  { id: 'capabilities', name: 'Capabilities', icon: 'layers', key: 'k' },
  { id: 'mapping', name: 'Mapping review', icon: 'link', key: 'm' },
  { id: 'exposure', name: 'Exposure map', icon: 'grid', key: 'e' },
  { id: 'preview', name: 'Customer-eyes preview', icon: 'eye', key: 'p' },
  { id: 'audit', name: 'Audit', icon: 'shield', key: 'a' },
];
const PATH = [
  { id: 'connect', t: 'Connect' }, { id: 'mapping', t: 'Map' }, { id: 'exposure', t: 'Package' }, { id: 'preview', t: 'Preview' }, { id: 'audit', t: 'Prove' },
];
const nextStep = (r) => (r === 'capabilities' ? PATH[1] : PATH[Math.min(PATH.findIndex((p) => p.id === r) + 1, PATH.length - 1)]);
const route = () => { const h = location.hash.slice(1); return ROUTES.some((r) => r.id === h) ? h : 'connect'; };

// ---------- model helpers ----------
const cap = (id) => M.capabilities.find((c) => c.id === id);
const capName = (id) => st.names[id] || cap(id).name;
const acct = (id) => M.accounts.find((a) => a.id === id);
const plan = (id) => M.plans.find((p) => p.id === id);
const role = (id) => M.roles.find((r) => r.id === id);
const person = (id) => M.people.find((p) => p.id === id);
const COLS = [
  ...M.plans.map((p) => ({ id: p.id, g: 'Plans', name: p.name, kind: 'plan' })),
  ...M.roles.map((r) => ({ id: r.id, g: 'Roles', name: r.name, kind: 'role' })),
  ...M.accounts.map((a) => ({ id: a.id, g: 'Accounts', name: a.name, kind: 'account' })),
];
const destructive = (c) => cap(c).chips.includes('Destructive');
const acctLevel = (ex, c, a) => { const v = ex[c][a]; return v == null ? ex[c][acct(a).plan] : v; };
const eff = (c, p, which = 'draft') => { const ex = st[which]; const pp = person(p); return Math.min(acctLevel(ex, c, pp.account), ex[c][pp.role]); };
const changes = () => {
  const out = [];
  for (const c of Object.keys(st.draft)) for (const col of COLS) {
    const a = st.live[c][col.id], b = st.draft[c][col.id];
    if (a !== b) out.push({ cap: c, col, from: a, to: b, key: `${c}|${col.id}`, pending: st.pending.includes(`${c}|${col.id}`) });
  }
  return out;
};
const lvName = (v, col) => (v == null ? `Same as ${plan(acct(col.id).plan).name}` : M.levels[v].label);

// ---------- shell ----------
function shell() {
  const r = route();
  const done = {
    connect: st.connected, mapping: M.review.every((x) => st.review[x.id]), exposure: st.published > 0,
    preview: st.previewSeen && st.published > 0, audit: !!st.verified,
  };
  const reviewLeft = M.review.filter((x) => !st.review[x.id]).length;
  const next = nextStep(r);
  return `
  <div class="app" id="app">
    <aside class="side" aria-label="Studio navigation">
      <div class="brand">${logo()}<div><b>Facet</b> <span>Studio</span></div></div>
      <div class="vendor"><div class="mark">H</div><div><div>${esc(M.vendor.name)}</div><small>Vendor workspace</small></div></div>
      <nav class="nav">
        ${ROUTES.map((x) => `<a href="#${x.id}" ${x.id === r ? 'aria-current="page"' : ''}>${ic(x.icon)}<span>${x.name}</span>${x.id === 'mapping' && reviewLeft ? `<span class="count" title="${reviewLeft} waiting">${reviewLeft}</span>` : ''}</a>`).join('')}
      </nav>
      <div class="navlabel">Signed in</div>
      <div class="me"><div class="av">${M.me.initials}</div><div><div>${esc(M.me.name)}</div><small>${esc(M.me.role)}</small></div></div>
    </aside>
    <div class="main">
      <header class="top">
        <button class="menu" id="menu" aria-label="Open navigation">${ic('menu')}</button>
        <nav class="path" aria-label="Demo path">
          ${PATH.map((p, i) => `${i ? '<i></i>' : ''}<a href="#${p.id}" class="${done[p.id] ? 'done' : ''}" ${p.id === r ? 'aria-current="step"' : ''}><span class="n"><span>${i + 1}</span></span><span class="t">${p.t}</span></a>`).join('')}
        </nav>
        <button class="search" id="openPal" aria-label="Search and commands">${ic('search')}<span class="lbl">Jump to…</span><kbd>⌘K</kbd></button>
        ${r !== 'audit' ? `<a class="btn primary sm next" href="#${next.id}"><span class="t">Next: </span>${next.t}</a>` : ''}
      </header>
      <main class="page" id="page">${SCREENS[r]()}</main>
      <div class="banner">Clickable mock-up for review (M7a). Demo data from the Halvard seed; usage counts are sample numbers.</div>
    </div>
  </div>
  ${draftBar(r)}`;
}
const logo = () => `<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3 16 16 3 16z" fill="#a5b4fc"/><path d="M16 3 29 16 16 16z" fill="#7b93ff"/><path d="M29 16 16 29 16 16z" fill="#3b5bdb"/><path d="M3 16 16 16 16 29z" fill="#5c7cfa"/></svg>`;
const head = (title, sub, extra = '', who = '') => `<div class="head"><div class="grow">${who ? `<div class="who">${ic('user')} ${who}</div>` : ''}<h1>${title}</h1><p>${sub}</p></div>${extra}</div>`;

function draftBar(r) {
  const ch = changes();
  if (!ch.length || r === 'connect') return '';
  const open = ch.filter((c) => !c.pending);
  if (!open.length) return `<div class="draft" role="status"><span class="d"></span><p>${ch.length} change${ch.length > 1 ? 's' : ''} waiting for Ruth Okonkwo, security lead.</p><button class="btn ghost sm" data-act="discard">Withdraw</button></div>`;
  return `<div class="draft" role="status"><span class="d"></span><p><b>${open.length}</b> unpublished change${open.length > 1 ? 's' : ''}. Customers still see the live version.</p>
    <button class="btn ghost sm" data-act="discard">Discard</button>
    ${r !== 'preview' ? `<a class="btn ghost sm" href="#preview">Preview</a>` : ''}
    <button class="btn primary sm" data-act="impact">Review impact</button></div>`;
}

// ---------- screens ----------
const SCREENS = {};

SCREENS.connect = () => {
  const steps = M.connect.steps;
  const running = st.connecting >= 0 && !st.connected;
  const status = (i) => (st.connected || i < st.connecting ? 'ok' : i === st.connecting ? 'run' : 'wait');
  const readout = st.connecting < 0 && !st.connected
    ? `<div class="empty">${ic('spark')}<b>Nothing connected yet</b>Point Facet at your API and your component library. Facet reads both, proposes how they fit, and asks only about what it is unsure of.</div>`
    : `<header>${ic(st.connected ? 'check' : 'sync')}<b>${st.connected ? 'Connected' : 'Reading…'}</b><span class="spacer"></span>${st.connected ? '<span class="chip ok">Sync on</span>' : ''}</header>
       <ol>${steps.map((s, i) => `<li class="${status(i)}"><span class="dot">${status(i) === 'ok' ? '✓' : ''}</span><div><b>${esc(s.label)}</b><span>${status(i) === 'wait' ? 'Waiting' : status(i) === 'run' ? 'Working…' : esc(s.result)}</span></div></li>`).join('')}</ol>
       ${st.connected ? `<div class="stats"><div><b>12</b><span>operations</span></div><div><b>4</b><span>elements</span></div><div><b>4</b><span>components</span></div><div><b>22</b><span>bindings, 2 to check</span></div></div>` : ''}`;
  return head('Connect your product', 'Once, by a developer. After this, your product team runs everything in plain language and nobody maintains UI glue.', '', 'For <b>Theo Brandt</b>, developer. Once, about two minutes.') + `
  <div class="connect">
    <div class="card form" id="connectForm">
      <div class="field"><label>Your API</label>
        <div class="seg" role="group" aria-label="API source">${[['url', 'OpenAPI URL'], ['file', 'Upload a file'], ['mcp', 'MCP server']].map(([k, t]) => `<button type="button" data-src="${k}" aria-pressed="${st.srcKind === k}">${t}</button>`).join('')}</div>
        <div class="input">${ic('globe')}<input id="specUrl" value="${st.srcKind === 'mcp' ? 'http://127.0.0.1:4300/mcp' : st.srcKind === 'file' ? 'halvard.json' : 'http://127.0.0.1:4200/openapi.json'}" aria-label="Spec location" ${running ? 'disabled' : ''}></div>
        <small>OpenAPI 3.x or an MCP server. Facet re-reads it on a schedule and on webhook.</small></div>
      <div class="field"><label for="lib">Your component library</label>
        <div class="input">${ic('package')}<input id="lib" value="@facet-app/demo-vendor-ui" ${running ? 'disabled' : ''}></div>
        <small>npm package or git ref. No library? Facet's neutral elements, themed with your tokens.</small></div>
      <div class="field"><label>Calling your API</label>
        <div class="input">${ic('key')}<input value="Halvard demo key · stored in Facet's key vault" readonly aria-label="Credential"></div>
        <small>Encrypted per customer and never sent to a browser. Customers' embeds only ever hold a 5 to 15 minute session.</small></div>
      <div class="row"><button type="button" class="btn primary" data-act="connect" ${running ? 'disabled' : ''}>${st.connected ? 'Re-read now' : 'Connect'}</button><span class="note">Read-only. Nothing is shown to customers until your PM approves it.</span></div>
    </div>
    <div class="card readout" aria-live="polite">${readout}</div>
  </div>
  ${st.connected ? `<div class="card handoff"><p><b>You're done.</b> Lena can take it from here: 2 bindings to check, then packaging. You'll only hear from Facet if a contract change needs a developer, which is rare.</p><a class="btn primary" href="#mapping">Review 2 bindings</a><a class="btn" href="#capabilities">See capabilities</a></div>` : ''}`;
};

SCREENS.capabilities = () => {
  return head('What your product can do', 'Facet grouped Halvard\u2019s 12 API operations into 5 capabilities, named the way customers talk. Rename any of them: customers and their AI assistants see your words.',
    `<button class="btn" data-act="tech" aria-pressed="${st.tech}">${ic('code')} ${st.tech ? 'Hide' : 'Show'} technical details</button>`) + `
  <div class="caps">${M.capabilities.map((c) => {
    const ex = st.live[c.id];
    return `<article class="card cap">
      <h3 id="h-${c.id}"><span class="nm">${esc(capName(c.id))}</span><button data-rename="${c.id}" aria-label="Rename ${esc(capName(c.id))}">${ic('pencil')}</button></h3>
      <p>${esc(c.purpose)}</p>
      <div class="row">${c.chips.map((x) => `<span class="chip ${x === 'Destructive' ? 'bad' : x.startsWith('Never') ? 'acc' : x === 'Reversible' ? 'ok' : 'warn'}">${esc(x)}</span>`).join('')}</div>
      <dl><dt>Element</dt><dd>${esc(c.element)}, shown with ${esc(c.components.join(' and '))}</dd>
        ${c.actions.length ? `<dt>Actions</dt><dd>${esc(c.actions.join(', '))}</dd>` : ''}
        <dt>Plans today</dt><dd class="row" style="gap:6px">${M.plans.map((p) => lv(ex[p.id], `${p.name}: ${M.levels[ex[p.id]].short}`)).join('')}</dd>
        <dt>Approved</dt><dd class="muted">${esc(c.manifest)} by Lena Ortiz</dd></dl>
      ${st.tech ? `<div class="ops">${c.ops.map((o) => `<code>${esc(o)}</code>`).join('')}</div>` : ''}
      <div class="row"><a class="btn sm" href="#exposure" data-cap="${c.id}">Who can use it</a></div>
    </article>`;
  }).join('')}</div>`;
};

SCREENS.mapping = () => {
  const left = M.review.filter((x) => !st.review[x.id]).length;
  const items = M.review.map((x) => {
    const decided = st.review[x.id];
    const ch = st.choice[x.id];
    const comp = x.id === 'ack' ? alertFeedDemo(ch) : x.id === 'caption' ? riskCardDemo(ch) : syncDemo();
    return `<article class="card review" id="rv-${x.id}">
      <div class="stage">${comp}</div>
      <div class="side2">
        <div class="row"><span class="chip ${x.kind === 'sync' ? 'acc' : 'warn'}">${x.kind === 'sync' ? 'Contract change' : x.component}</span>${x.kind !== 'sync' ? `<span class="note">${esc(x.where)}</span>` : '<span class="note">from the next Halvard release</span>'}</div>
        <h3>${x.kind === 'sync' ? esc(x.title) : `Should ${esc(x.where)} use <u>${esc(x.proposal)}</u>?`}</h3>
        ${x.confidence ? `<div class="conf"><span>Facet is ${Math.round(x.confidence * 100)}% sure</span><span class="bar"><i style="width:${x.confidence * 100}%"></i></span></div>` : ''}
        <p class="muted" style="margin:0;font-size:14px">${esc(x.why)}</p>
        ${decided ? `<div class="decided">${ic('check')} ${esc(decided)}<span class="spacer"></span><button class="btn ghost sm" data-undo="${x.id}">${ic('undo')} Undo</button></div>`
          : `<div class="opts" role="radiogroup" aria-label="Choose">${x.options.map((o, i) => `<button class="opt" role="radio" data-opt="${x.id}" data-v="${esc(o)}" aria-pressed="${ch === o}" aria-checked="${ch === o}"><span class="rad"></span>${esc(o)}${i === 0 ? '<small>Facet\u2019s pick</small>' : ''}</button>`).join('')}</div>
            <div class="row"><button class="btn primary" data-decide="${x.id}">${ic('check')} Confirm</button><span class="note">Recorded in Audit. Embeds update with the next element version.</span></div>`}
      </div></article>`;
  }).join('');
  return head(left ? `${left} thing${left > 1 ? 's' : ''} need${left > 1 ? '' : 's'} you` : 'Nothing needs you',
    left ? 'Facet bound <b>20 of 22</b> fields on its own and is unsure about two. One API change also waits for you. Each is shown on your own component, with live data.' : 'All 22 bindings are confirmed. Facet will ask again only when a contract change needs a person.',
    `<button class="btn" data-act="confident">${st.showConfident ? 'Hide' : 'Show'} the 20 confident bindings</button>`) + items +
    (st.showConfident ? `<div class="card scroll"><table class="list"><thead><tr><th>Component</th><th>Shows</th><th>From</th><th>Sure</th></tr></thead><tbody>${M.confident.map(([c, s, f, p]) => `<tr><td>${c}</td><td>${esc(s)}</td><td>${esc(f)}</td><td class="pct">${Math.round(p * 100)}%</td></tr>`).join('')}</tbody></table></div>` : '');
};
function alertFeedDemo(ch) {
  const a = S['acme-bank'].alerts.find((x) => x.title.startsWith('Kerberoasting'));
  return `<div class="cds alert"><div class="h"><span class="tag red">Sev 2</span>${esc(a.title)}</div><p>${esc(a.description)}</p><div class="meta"><span>${esc(a.hostname)}</span><span>${esc(a.technique)}</span><span>8 min ago</span></div>
    ${ch === 'Leave the button off' ? '' : `<div class="actions"><button class="cbtn sec hilite" data-tag="${ch === 'Resolve alert' ? 'Resolve alert · 55%' : ''}" tabindex="-1">Acknowledge</button></div>`}</div>`;
}
function riskCardDemo(ch) {
  const h = S['acme-bank'].hosts[0];
  const val = { OS: h.os, Owner: h.owner, IP: h.ip, 'Leave empty': '' }[ch] ?? h.os;
  return `<div class="cds cds-card"><div class="row" style="justify-content:space-between"><h4>${esc(h.hostname)}</h4><span class="tag red">critical</span></div>
    <div class="cap2 ${val ? 'hilite' : ''}" data-tag="${esc(ch)} · ${ch === 'OS' ? '37%' : 'your pick'}">${esc(val) || '&nbsp;'}</div>
    <div class="big">${h.risk_score}<small> / 100</small></div><div class="meter"><i style="width:${h.risk_score}%"></i></div></div>`;
}
function syncDemo() {
  return `<div class="cds alert" style="border-left-color:#8d8d8d"><div class="h"><span class="tag gry hilite" data-tag="removed upstream">Info</span>Agent heartbeat delayed</div><p>The Halvard agent missed 3 consecutive heartbeats.</p><div class="meta"><span>acme-ws-0286</span><span>T1562.001</span><span>44 min ago</span></div></div>`;
}

SCREENS.exposure = () => {
  const tabs = `<div class="seg" role="group" aria-label="View">${[['matrix', 'By audience'], ['packages', 'Packages']].map(([k, t]) => `<button data-tab="${k}" aria-pressed="${st.expoTab === k}">${t}</button>`).join('')}</div>`;
  const legend = `<div class="legend">${M.levels.map((l) => lv(l.id, l.label)).join('')}</div>`;
  const body = prints() + (st.expoTab === 'packages' ? packages() : matrix());
  return head('Who can see and do what', 'Package your capabilities per plan, role and account. The strictest setting wins. Changes stay a draft until you publish them.', tabs) +
    `<div class="toolbar">${legend}<span class="spacer"></span><span class="note">${ic('keyboard', 'sr')}Arrows move · <kbd>1</kbd>–<kbd>4</kbd> set · <kbd>Enter</kbd> options</span></div>` + body;
};
function prints() {
  const caps = M.capabilities;
  const plans = M.plans.map((p) => { const ls = caps.map((c) => [st.draft[c.id][p.id], capName(c.id)]); const n = ls.filter(([l]) => l > 0).length; return `<div><b>${p.name}</b>${print(ls, `${p.name}: ${n} of ${caps.length} capabilities`)}<small>${n} of ${caps.length} capabilities, ${ls.filter(([l]) => l >= 2).length} with actions</small></div>`; });
  const people = M.people.map((pp) => { const ls = caps.map((c) => [eff(c.id, pp.id), capName(c.id)]); return `<div><b>${pp.name}</b>${print(ls, `${pp.name}: effective access`)}<small>${esc(role(pp.role).name)}, ${esc(acct(pp.account).name)}</small></div>`; });
  return `<div class="prints" aria-label="Access at a glance">${plans.join('')}${people.join('')}</div>`;
}
function matrix() {
  const [fr, fc] = st.focus;
  const groups = ['Plans', 'Roles', 'Accounts'];
  const thead = `<thead><tr><th></th>${groups.map((g) => `<th class="grp" colspan="${COLS.filter((c) => c.g === g).length}">${g}</th>`).join('')}</tr>
    <tr><th style="text-align:left;padding-left:16px">Capability</th>${COLS.map((c, i) => `<th class="${i === 0 || COLS[i - 1].g !== c.g ? 'gl' : ''}">${esc(c.name)}${c.kind === 'account' ? `<br><small class="note">${plan(acct(c.id).plan).name}</small>` : ''}</th>`).join('')}</tr></thead>`;
  const rows = M.capabilities.map((c, r) => `<tr><th scope="row"><button data-rulecap="${c.id}"><b>${esc(capName(c.id))}</b><small>${esc(c.element)}${c.actions.length ? ' · ' + esc(c.actions.join(', ')) : ''}</small></button></th>
    ${COLS.map((col, ci) => {
      const v = st.draft[c.id][col.id];
      const shown = v == null ? st.draft[c.id][acct(col.id).plan] : v;
      const changed = v !== st.live[c.id][col.id];
      return `<td class="${ci === 0 || COLS[ci - 1].g !== col.g ? 'gl' : ''}"><button class="cell l${shown} ${v == null ? 'inh' : ''} ${r === fr && ci === fc ? 'focus' : ''}" data-r="${r}" data-c="${ci}" tabindex="${r === fr && ci === fc ? 0 : -1}" aria-label="${esc(capName(c.id))}, ${esc(col.name)}: ${esc(lvName(v, col))}">${gem(shown, v == null)}<span>${M.levels[shown].short}</span>${changed ? '<span class="dot" title="Changed in draft"></span>' : ''}</button></td>`;
    }).join('')}</tr>`).join('');
  return `<div class="matrix" role="grid"><table>${thead}<tbody>${rows}</tbody></table></div>
    <div class="card explain" id="explain" aria-live="polite" style="margin-top:12px">${ic('info')}<span>${explainCell(fr, fc)}</span></div>
    ${rulesPanel()}`;
}
function explainCell(r, ci) {
  const c = M.capabilities[r], col = COLS[ci], ex = st.draft[c.id];
  const v = ex[col.id], name = `<b>${esc(capName(c.id))}</b>`;
  if (col.kind === 'plan') {
    const accts = plan(col.id).accounts.map((a) => acct(a).name).join(', ');
    return `Customers on <b>${col.name}</b> (${esc(accts)}) get ${name} at <b>${M.levels[v].label}</b>. A role or account setting can narrow it, never widen it.`;
  }
  if (col.kind === 'role') return `<b>${col.name}s</b> get at most <b>${M.levels[v].label}</b> on ${name}, in every account.${c.id === 'contain' && v >= 2 ? ' Each request goes to a SOC lead to approve.' : ''}`;
  const a = acct(col.id);
  return v == null ? `<b>${esc(a.name)}</b> follows its plan, ${plan(a.plan).name}: <b>${M.levels[ex[a.plan]].label}</b> on ${name}. Set a level here to make an exception for this account.`
    : `<b>${esc(a.name)}</b> has an exception: <b>${M.levels[v].label}</b> on ${name} (its plan gives ${M.levels[ex[a.plan]].label}).`;
}
function rulesPanel() {
  const c = cap(st.ruleCap);
  const rules = M.rules[c.id] ?? [];
  return `<div class="rules"><div class="card"><div class="row"><h3>Field rules: ${esc(capName(c.id))}</h3><span class="spacer"></span><button class="btn ghost sm">+ Add rule</button></div>
    <p class="note" style="margin:0 0 8px">Rules inside a capability, in sentences. Underlined words can be changed.</p>
    ${rules.map((x) => `<div class="rule">${ic('check')}<div>${esc(x.text).replace(/\[\[(.+?)\]\]/g, '<u tabindex="0">$1</u>')}<small>${esc(x.why)}</small></div></div>`).join('')}</div>
    <div class="card"><h3>What it does</h3><p class="muted" style="margin:0 0 12px;font-size:14px">${esc(c.purpose)}</p>
      <div class="row">${c.chips.map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</div>
      <ul class="pkg" style="list-style:none;padding:0;margin:12px 0 0"><li class="row" style="padding:0">${M.plans.map((p) => `${esc(p.name)} ${lv(st.draft[c.id][p.id])}`).join(' <span class="note">·</span> ')}</li></ul></div></div>`;
}
function packages() {
  return `<div class="pkgs">${M.plans.map((p) => {
    const accts = M.accounts.filter((a) => a.plan === p.id).map((a) => a.name);
    return `<article class="card pkg ${p.id === 'enterprise' ? 'ent' : ''}"><div><h3>${p.name}</h3><div class="acc">${esc(accts.join(', '))}</div></div>
      <ul>${M.capabilities.map((c) => { const v = st.draft[c.id][p.id]; return `<li class="${v === 0 ? 'off' : ''}"><span>${esc(capName(c.id))}</span>${lv(v, v === 2 ? 'With approval' : M.levels[v].short)}</li>`; }).join('')}</ul>
      <div class="row"><button class="btn sm" data-tab="matrix">Edit in the map</button><span class="note">This is what sales can promise.</span></div></article>`;
  }).join('')}</div>`;
}

SCREENS.preview = () => {
  st.previewSeen = true;
  const p = person(st.person), a = acct(p.account), pl = plan(a.plan);
  const ch = changes().filter((x) => !x.pending);
  const which = st.mode === 'draft' && ch.length ? 'draft' : 'live';
  const diffs = ch.length ? diffForPerson(p) : [];
  const modes = ch.length ? `<div class="seg" role="group" aria-label="Version">${[['draft', 'Your draft'], ['live', 'Live now']].map(([k, t]) => `<button data-mode="${k}" aria-pressed="${st.mode === k}">${t}</button>`).join('')}</div>` : '<span class="chip ok">Showing live</span>';
  return head('See it as your customer does', 'Pick a person. The same element, under the same rules, in the three places customers use it.', modes) + `
  <div class="aud" role="group" aria-label="Audience">${M.people.map((x) => `<button class="person" data-person="${x.id}" aria-pressed="${st.person === x.id}"><span class="av" style="background:${x.account === 'acme-bank' ? '#3b5bdb' : '#0b7a6a'}">${x.name[0]}</span><span><b>${x.name}</b><small>${esc(role(x.role).name)} · ${esc(acct(x.account).name)}</small></span></button>`).join('')}</div>
  <div class="audline"><span><b>${esc(p.name)}</b>, ${esc(role(p.role).name)} at ${esc(a.name)}, ${pl.name} plan</span><span class="sep"></span>${print(M.capabilities.map((c) => [eff(c.id, p.id, which), capName(c.id)]), `${p.name}: what they get`)}<span class="spacer"></span>
    <div class="seg" role="group" aria-label="Element">${[['hosts', 'Hosts'], ['alerts', 'Alerts'], ['users', 'Users']].map(([k, t]) => `<button data-el="${k}" aria-pressed="${st.element === k}">${t}</button>`).join('')}</div></div>
  ${which === 'draft' && diffs.length ? `<div class="diffbar">${ic('warn')}<span><b>Draft view.</b> ${diffs.map(esc).join(' ')}</span></div>` : ''}
  <div class="surfaces">
    <section class="surf"><div class="cap3">${ic('app')} Customer web app <code>&lt;HalvardHosts /&gt; · React</code></div>${webApp(p, which)}</section>
    <div class="stackcol">
      <section class="surf"><div class="cap3">${ic('file')} Plain HTML page <code>mount.js</code></div>${htmlPage(p, which)}</section>
      <section class="surf"><div class="cap3">${ic('chat')} AI assistant <code>MCP App</code></div>${assistant(p, which)}</section>
    </div>
  </div>
  ${whyPanel(p, which)}`;
};
function diffForPerson(p) {
  const out = [];
  for (const c of M.capabilities) {
    const a = eff(c.id, p.id, 'live'), b = eff(c.id, p.id, 'draft');
    if (a !== b) out.push(`${capName(c.id)} goes from ${M.levels[a].label} to ${M.levels[b].label} for ${p.name}${c.id === 'contain' && b < 2 ? ': the Isolate and Release buttons disappear everywhere.' : '.'}`);
  }
  return out.length ? out : [`Your draft does not change what ${p.name} gets.`];
}
const sevTag = (s) => ({ critical: '<span class="tag red">Sev 1</span>', high: '<span class="tag mag">Sev 2</span>', medium: '<span class="tag pur">Sev 3</span>', low: '<span class="tag blu">Sev 4</span>', informational: '<span class="tag gry">Info</span>' }[s]);
const ago = (iso) => { const m = Math.max(1, Math.round((Date.parse('2026-12-21T09:30:00Z') - Date.parse(iso)) / 60000)); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
function hostsFor(p) {
  const d = S[p.account], partner = p.role === 'mssp-partner', standard = acct(p.account).plan === 'standard';
  let rows = d.hosts;
  const scoped = partner ? rows.filter((h) => h.tags.includes('tier-0')).length : 0;
  if (partner) rows = rows.filter((h) => !h.tags.includes('tier-0'));
  const total = d.hostCount - scoped;
  const shown = standard ? Math.min(25, total) : total;
  return { rows, partner, scoped, total, shown, capped: standard && total > 25 };
}
function notAvail(title, why) { return `<div class="na"><b>${esc(title)}</b>${esc(why)}</div>`; }
function actionBtns(p, which, h) {
  const lvl = eff('contain', p.id, which);
  if (lvl < 2) return '';
  const label = h.status === 'isolated' ? 'Release host' : 'Isolate host';
  const pill = lvl === 2 ? '<span class="pill">Needs approval</span>' : '';
  return `<button class="cbtn ${h.status === 'isolated' ? '' : 'dang'}" data-try="${esc(label)}" data-host="${esc(h.hostname)}">${label}${pill}</button>`;
}
function webApp(p, which) {
  const a = acct(p.account);
  const bar = `<div class="bar"><b>${esc(a.name)}</b><span>Security portal</span><span class="sp"></span><span>${esc(p.name)}</span></div>`;
  let inner;
  if (st.element === 'hosts') {
    if (eff('fleet', p.id, which) === 0) inner = notAvail('Hosts is not available', 'Your plan does not include this view. Contact Halvard to add it.');
    else {
      const H = hostsFor(p), sel = H.rows[0];
      inner = `<div class="ptitle"><h4>Hosts</h4><span class="n">${H.capped ? `${H.shown} of ${H.total} shown` : `${fmt(H.shown)} hosts`}</span><span class="sp"></span>${H.partner ? '<span class="pchip">Some fields masked</span>' : ''}${H.capped ? '<span class="pchip y">Plan limit</span>' : ''}<button class="cbtn ghost" data-explain>Explain</button></div>
      <div class="scroll"><table class="ctable"><thead><tr><th>Hostname</th><th class="opt-col">OS</th><th>Owner</th><th>Risk</th><th class="opt-col">IP</th><th>Status</th></tr></thead><tbody>
      ${H.rows.slice(0, 7).map((h, i) => `<tr class="${i === 0 ? 'sel' : ''}"><td>${esc(h.hostname)}</td><td class="opt-col">${esc(h.os)}</td><td>${H.partner ? '<span class="masked">••••••</span>' : esc(h.owner.split('@')[0])}</td><td><span class="risk"><i><b style="width:${h.risk_score}%;background:${h.risk_score >= 80 ? '#da1e28' : h.risk_score >= 50 ? '#ff832b' : '#24a148'}"></b></i>${h.risk_score}</span></td><td class="opt-col"><code>${esc(h.ip)}</code></td><td><span class="tag ${h.status === 'isolated' ? 'red' : 'grn'}">${h.status === 'isolated' ? 'contained' : 'active'}</span></td></tr>`).join('')}
      </tbody></table></div>
      ${H.partner ? `<div class="pnote">${H.scoped} tier-0 hosts are handled by ${esc(a.name)}\u2019s own SOC and are not listed.</div>` : ''}
      <div class="actions"><span style="font:600 13px var(--plex)">${esc(sel.hostname)}</span>${actionBtns(p, which, sel) || `<span class="pnote" style="margin:0">${eff('contain', p.id, which) === 0 && eff('contain', p.id, 'live') > 0 ? '' : ''}</span>`}</div>`;
    }
  } else if (st.element === 'alerts') inner = alertsView(p, which, 6);
  else inner = usersView(p, which, 'web');
  return `<div class="portal ${p.account === 'borealis-cu' ? 'bcu' : ''}">${bar}<div class="inner cds">${inner}</div></div>`;
}
function alertsView(p, which, n) {
  const lvl = eff('triage', p.id, which);
  if (lvl === 0) return notAvail('Alerts is not available', 'Your plan does not include this view.');
  const d = S[p.account];
  return `<div class="ptitle"><h4>Alerts</h4><span class="n">${d.openAlerts} open</span></div>
    <div style="display:flex;flex-direction:column;gap:8px">${d.alerts.slice(0, n).map((x) => `<div class="alert" style="max-width:none;border-left-color:${x.severity === 'critical' ? '#da1e28' : x.severity === 'high' ? '#d02670' : '#8a3ffc'}"><div class="h">${sevTag(x.severity)}${esc(x.title)}</div><p>${esc(x.description)}</p><div class="meta"><span>${esc(x.hostname)}</span><span>${esc(x.technique)}</span><span>${ago(x.created_at)}</span>${lvl >= 2 ? `<button class="cbtn ghost" data-try="Resolve alert" data-host="${esc(x.hostname)}">Resolve</button>` : ''}</div></div>`).join('')}</div>
    <div class="pnote">Text from Halvard is shown as text: the injected instruction and the HTML in these alerts do nothing.</div>`;
}
function usersView(p, which, surface) {
  if (surface === 'ai') return notAvail('Not available in AI assistants', 'Halvard does not show personal data about employees inside AI assistants.');
  if (eff('accounts', p.id, which) === 0) return notAvail('People is not available', p.role === 'mssp-partner' ? 'People data stays with the customer\u2019s own staff.' : 'Your plan does not include this view.');
  const d = S[p.account], lvl = eff('accounts', p.id, which);
  return `<div class="ptitle"><h4>People</h4><span class="n">${d.userCount} people</span></div><div class="scroll"><table class="ctable"><thead><tr><th>Name</th><th>Email</th><th class="opt-col">Department</th><th>Sessions</th></tr></thead><tbody>
    ${d.users.slice(0, 5).map((u) => `<tr><td>${esc(u.display_name)}</td><td>${esc(u.email)}</td><td class="opt-col">${esc(u.department)}</td><td>${u.active_sessions}</td></tr>`).join('')}</tbody></table></div>
    ${lvl >= 2 ? `<div class="actions"><button class="cbtn dang" data-try="Revoke sessions" data-host="${esc(d.users[0].display_name)}">Revoke sessions<span class="pill">Needs approval</span></button><span class="pnote" style="margin:0">Mon to Fri, 06:00 to 22:00 London time</span></div>` : ''}`;
}
function htmlPage(p, which) {
  const a = acct(p.account);
  let inner;
  if (st.element === 'hosts') {
    if (eff('fleet', p.id, which) === 0) inner = notAvail('Hosts is not available', 'Your plan does not include this view.');
    else {
      const H = hostsFor(p);
      inner = `<ul>${H.rows.slice(0, 4).map((h) => `<li><span>${esc(h.hostname)}</span><span class="tag ${h.status === 'isolated' ? 'red' : 'grn'}">${h.status === 'isolated' ? 'contained' : 'active'}</span><span>${h.risk_score}</span></li>`).join('')}</ul>
        <div class="actions">${actionBtns(p, which, H.rows[0])}</div>`;
    }
  } else if (st.element === 'alerts') inner = eff('triage', p.id, which) ? `<ul>${S[p.account].alerts.slice(0, 4).map((x) => `<li>${sevTag(x.severity)}<span style="overflow-wrap:anywhere">${esc(x.title)}</span></li>`).join('')}</ul>` : notAvail('Alerts is not available', '');
  else inner = usersView(p, which, 'html');
  return `<div class="htmlpage"><div class="crumbs">intranet.${esc(S[p.account].org.domain)} / security / status.html</div><h5>${esc(a.name)} · Security status</h5><div class="cds" style="background:none">${inner}</div></div>`;
}
function assistant(p, which) {
  const ask = { hosts: 'Which hosts need attention right now?', alerts: 'What came in overnight?', users: 'Who has the most active sessions?' }[st.element];
  let body;
  if (st.element === 'users') body = `<div class="msg a">I can\u2019t show people data here. Halvard keeps employee details out of AI assistants, so please use the security portal for this.</div>`;
  else if (st.element === 'alerts') {
    body = eff('triage', p.id, which) ? `<div class="msg a">${S[p.account].alerts.length} new since yesterday evening. The newest:</div><div class="mcp"><div class="mh">${ic('app')} Halvard · Alerts</div><div class="mb cds">${S[p.account].alerts.slice(0, 3).map((x) => `<div class="mrow">${sevTag(x.severity)}<span style="margin-left:0;overflow-wrap:anywhere">${esc(x.title)}</span></div>`).join('')}</div></div>` : `<div class="msg a">Alerts isn\u2019t part of your Halvard plan.</div>`;
  } else if (eff('fleet', p.id, which) === 0) body = `<div class="msg a">Hosts isn\u2019t part of your Halvard plan.</div>`;
  else {
    const H = hostsFor(p);
    body = `<div class="msg a">These ${Math.min(3, H.rows.length)} have the highest risk at ${esc(acct(p.account).name)}:</div>
      <div class="mcp"><div class="mh">${ic('app')} Halvard · Hosts</div><div class="mb cds">${H.rows.slice(0, 3).map((h) => `<div class="mrow"><span>${esc(h.hostname)}</span><span class="tag ${h.risk_score >= 80 ? 'red' : 'gry'}">${h.risk_score}</span></div>`).join('')}
      ${actionBtns(p, which, H.rows[0]) ? `<div class="actions">${actionBtns(p, which, H.rows[0])}</div>` : ''}</div></div>`;
  }
  return `<div class="chat"><div class="msg u">${esc(ask)}</div>${body}</div>`;
}
function whyPanel(p, which) {
  const a = acct(p.account), items = [];
  const L = (c) => eff(c, p.id, which);
  items.push(['info', `${a.name} is on the ${plan(a.plan).name} plan`, 'tenant.tier']);
  if (st.element === 'hosts') {
    items.push([L('fleet') ? 'eye' : 'minus', `${capName('fleet')}: ${M.levels[L('fleet')].label}`, 'exposure:fleet']);
    items.push([LV_ICON[L('contain')], `${capName('contain')}: ${M.levels[L('contain')].label}${L('contain') === 2 ? ', a SOC lead approves' : L('contain') === 0 ? ', no Isolate or Release buttons' : ''}`, 'manifest:halvard.hosts#isolateHost']);
    if (p.role === 'mssp-partner') { items.push(['lock', 'Device owners masked', 'partners-no-pii']); items.push(['lock', '2 tier-0 hosts left out', 'partners-no-tier-0']); items.push(['lock', 'At most 120 reads a minute', 'partner-read-rate']); }
    if (a.plan === 'standard') items.push(['lock', 'Up to 25 hosts per view', 'standard-plan-rows']);
    items.push([a.plan === 'enterprise' && p.role === 'soc-lead' ? 'check' : 'lock', a.plan === 'enterprise' && p.role === 'soc-lead' ? 'Can export to CSV' : 'Export to CSV is off', 'enterprise-leads-export']);
  } else if (st.element === 'alerts') {
    items.push([LV_ICON[L('triage')], `${capName('triage')}: ${M.levels[L('triage')].label}`, 'manifest:halvard.alerts#resolveAlert']);
    items.push(['shield', 'Alert text rendered as text, never markup', 'principle 5']);
    if (a.plan === 'standard') items.push(['lock', 'Up to 50 alerts per view', 'standard-plan-rows']);
  } else {
    items.push([LV_ICON[L('accounts')], `${capName('accounts')}: ${M.levels[L('accounts')].label}`, 'customer-staff-only']);
    items.push(['lock', 'Never inside AI assistants', 'no-ai-assistants']);
    items.push(['lock', 'Revoke only Mon to Fri, 06:00 to 22:00 London', 'revoke-window']);
  }
  items.push(['globe', 'Data stays in EU West and US East', 'residency']);
  return `<div class="card why"><h3>Why ${esc(p.name)} sees this</h3><ul>${items.map(([i, t, r]) => `<li>${ic(i)}<span>${esc(t)}<small>${esc(r)}</small></span></li>`).join('')}</ul></div>`;
}

SCREENS.audit = () => {
  const f = st.auditFilter, q = st.auditQ.toLowerCase();
  const list = st.audit.filter((e) => (f === 'all' || e.kind === f) && (!q || `${e.who} ${e.what} ${e.acct} ${e.rule}`.toLowerCase().includes(q)));
  const ICON = { allow: 'check', deny: 'x', mask: 'eye', approval: 'hand' };
  const v = st.verified;
  const chain = v === 'running' ? `<div class="card chain"><div class="ic">${ic('chain')}</div><p><b>Checking the chain…</b><small>Each entry\u2019s hash against the one before it, per customer.</small><span class="prog"><i id="prog"></i></span></p></div>`
    : v ? `<div class="card chain ok"><div class="ic">${ic('shield')}</div><p><b>Chain intact.</b> ${fmt(M.auditTotal + st.audit.length - M.audit.length)} entries checked across Acme Bank and Borealis Credit Union.<small>Head <code>9f3c2a71e4b0</code> · checked just now</small></p><button class="btn sm" data-act="siem">Export to SIEM</button></div>`
    : `<div class="card chain"><div class="ic">${ic('chain')}</div><p><b>Tamper-evident log.</b> Every render, action and Studio change, each linked to the one before it.<small>${fmt(M.auditTotal + st.audit.length - M.audit.length)} entries · last verified yesterday</small></p><button class="btn primary" data-act="verify">${ic('shield')} Verify chain</button></div>`;
  return head('What happened, and who decided', 'Every decision in plain language, with the rule that made it.',
    `<div class="seg" role="group" aria-label="Filter">${[['all', 'Everything'], ['action', 'Actions'], ['render', 'Renders'], ['studio', 'Studio changes']].map(([k, t]) => `<button data-af="${k}" aria-pressed="${f === k}">${t}</button>`).join('')}</div>`) + chain + `
  <div class="toolbar"><div class="input" style="flex:1;max-width:420px">${ic('search')}<input id="aq" placeholder="Search people, hosts, rules" value="${esc(st.auditQ)}" aria-label="Search the log" style="font-family:var(--font);font-size:16px"></div></div>
  <div class="card">${list.length ? `<ul class="log">${list.map((e) => `<li class="${e.fresh ? 'new' : ''}"><time>${esc(e.t)}</time><span class="ico ${e.decision}">${ic(ICON[e.decision])}</span><p><b>${esc(e.who)}</b> <span class="muted">(${esc(e.role)}, ${esc(e.acct)})</span> ${esc(e.verb)} ${esc(e.what)}<small>${{ allow: 'Allowed', deny: 'Denied', mask: 'Shown with limits', approval: 'Waiting for approval' }[e.decision]} by <code>${esc(e.rule)}</code></small></p><span class="hash">${hash(e.what + e.t)}</span></li>`).join('')}</ul>` : `<div class="empty">${ic('search')}<b>No entries match</b>Try another word or show everything.</div>`}</div>`;
};
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0).toString(16).padStart(8, '0') + '…'; };

// ---------- modals ----------
let layer = null;
function openLayer(html, onMount) {
  closeLayer();
  layer = document.createElement('div');
  layer.className = 'scrim';
  setHTML(layer, html);
  layer.addEventListener('mousedown', (e) => { if (e.target === layer) closeLayer(); });
  document.body.append(layer);
  onMount?.(layer);
  ($('[autofocus]', layer) ?? $('button,input', layer))?.focus();
}
function closeLayer() { layer?.remove(); layer = null; $('.cellmenu')?.remove(); }

function seeText(c, from, to, col) {
  const who = col.kind === 'plan' ? `${col.name} customers` : col.kind === 'role' ? `${col.name}s` : col.name;
  if (to < from) {
    if (c === 'contain' && to < 2) return `The Isolate host and Release host buttons disappear for ${who}. Hosts stay visible.${to === 0 ? '' : ''}`;
    if (to === 0) return `${who} see "${cap(c).element} is not available" in their apps and AI assistants.`;
    if (to === 1) return `${who} keep seeing ${cap(c).element.toLowerCase()} but lose its actions.`;
    return `${who} must ask a SOC lead to approve each action.`;
  }
  return `${who} gain ${M.levels[to].label.toLowerCase()} on ${capName(c)}.`;
}
function impact() {
  const ch = changes().filter((x) => !x.pending);
  const blocks = ch.map((x) => {
    const affected = x.col.kind === 'plan' ? M.accounts.filter((a) => a.plan === x.col.id && st.draft[x.cap][a.id] == null) : x.col.kind === 'account' ? [acct(x.col.id)] : M.accounts;
    const u = affected.map((a) => M.usage[x.cap][a.id]);
    const embeds = u.reduce((s, y) => s + y.embeds.web + y.embeds.html + y.embeds.ai, 0);
    const uses = u.reduce((s, y) => s + y.uses, 0);
    const pend = u.reduce((s, y) => s + (y.pending ?? 0), 0);
    const from = x.from ?? st.live[x.cap][acct(x.col.id).plan], to = x.to ?? st.draft[x.cap][acct(x.col.id).plan];
    const widen = to > from, needs = widen && destructive(x.cap);
    const previewP = M.people.find((pp) => affected.some((a) => a.id === pp.account) && (x.col.kind !== 'role' || pp.role === x.col.id)) ?? M.people[0];
    return `<div class="change"><div class="t">${esc(capName(x.cap))} ${ic('arrow')} ${esc(x.col.name)}: ${lv(from)} ${ic('arrow')} ${lv(to)}<span class="spacer"></span>${needs ? '<span class="chip bad">Needs security approval</span>' : widen ? '<span class="chip warn">Widens access</span>' : '<span class="chip ok">Narrows access</span>'}</div>
      <div class="kpis"><div><b>${affected.length}</b><span>${esc(affected.map((a) => a.name).join(', '))}</span></div><div><b>${embeds}</b><span>active embeds</span></div><div><b>${fmt(uses)}</b><span>uses in 30 days</span></div><div><b>${pend}</b><span>${to < 2 && from >= 2 ? 'open requests cancelled' : 'open requests'}</span></div></div>
      <div class="sees">${ic('eye')}<span>${esc(seeText(x.cap, from, to, x.col))} <a href="#preview" data-prev="${previewP.id}">Preview as ${esc(previewP.name)}</a></span></div></div>`;
  }).join('');
  const needAny = ch.some((x) => { const f = x.from ?? 0, t = x.to ?? 0; return t > f && destructive(x.cap); });
  openLayer(`<div class="modal" role="dialog" aria-modal="true" aria-labelledby="impT"><header><div class="grow"><h2 id="impT">Before you publish</h2><p>Who this touches and how much they use it today.</p></div><button class="btn ghost sm" data-close aria-label="Close">${ic('x')}</button></header>
    <div class="body">${blocks}<label class="field"><span style="font-size:13px;font-weight:600">Note for the audit log</span><textarea class="textarea" id="pubNote">Containment from customers' own tools moves to Enterprise only.</textarea></label>
    <span class="note">Usage counts are sample numbers in this mock-up; the Studio reads them from gateway telemetry.</span></div>
    <footer><span class="note">${needAny ? 'Widening a destructive action goes to Ruth Okonkwo before it is live.' : 'Narrowing changes go live at once, for every surface.'}</span><span class="spacer"></span><button class="btn" data-close>Keep editing</button><button class="btn primary" id="publish" autofocus>${needAny ? 'Publish and request approval' : 'Publish'}</button></footer></div>`, (L) => {
    $('#publish', L).onclick = publish;
    $$('[data-close]', L).forEach((b) => (b.onclick = closeLayer));
    $$('[data-prev]', L).forEach((b) => (b.onclick = () => { st.person = b.dataset.prev; st.element = 'hosts'; st.mode = 'draft'; closeLayer(); }));
  });
}
function publish() {
  const note = $('#pubNote')?.value ?? '';
  const ch = changes().filter((x) => !x.pending);
  for (const x of ch) {
    const from = x.from ?? 0, to = x.to ?? 0;
    const text = `${capName(x.cap)} for ${x.col.name}: ${lvName(x.from, x.col)} → ${lvName(x.to, x.col)}`;
    if (to > from && destructive(x.cap)) {
      st.pending.push(x.key);
      st.audit.unshift({ t: '09:31', who: 'Lena Ortiz', role: 'PM', acct: 'Halvard', kind: 'studio', verb: 'asked Ruth Okonkwo to approve', what: text, rule: 'studio:exposure#widen-destructive', decision: 'approval', fresh: true });
    } else {
      st.live[x.cap][x.col.id] = x.to;
      st.audit.unshift({ t: '09:31', who: 'Lena Ortiz', role: 'PM', acct: 'Halvard', kind: 'studio', verb: 'published', what: `${text}${note ? `. "${note}"` : ''}`, rule: `studio:exposure → manifest:${cap(x.cap).manifest}`, decision: 'allow', fresh: true });
    }
  }
  st.published++;
  st.verified = null;
  st.mode = 'live';
  closeLayer();
  render();
  const p = ch.some((x) => x.cap === 'contain' && x.col.id === 'standard') ? 'bea' : st.person;
  toast(`Published. Customers get it on their next render.`, `Preview as ${person(p).name}`, () => { st.person = p; st.element = 'hosts'; location.hash = 'preview'; render(); });
}

function cellMenu(r, ci, anchor) {
  $('.cellmenu')?.remove();
  const c = M.capabilities[r], col = COLS[ci], v = st.draft[c.id][col.id];
  const m = document.createElement('div');
  m.className = 'cellmenu';
  m.setAttribute('role', 'menu');
  setHTML(m, `<header><b>${esc(capName(c.id))}</b>${esc(col.g.slice(0, -1))}: ${esc(col.name)}</header>
    ${M.levels.map((l) => { const off = !c.actions.length && l.id >= 2; return `<button role="menuitemradio" aria-checked="${v === l.id}" class="${v === l.id ? 'on' : ''}" data-set="${l.id}" ${off ? 'disabled' : ''}>${lv(l.id)}<span><small>${off ? 'No actions in this capability' : l.id === 3 && destructive(c.id) ? 'Destructive: a security lead approves this setting' : esc(l.help)}</small></span><kbd>${l.id + 1}</kbd></button>`; }).join('')}
    ${col.kind === 'account' ? `<div class="inh"><button data-set="inherit" aria-checked="${v == null}">${ic('undo')}<span>Follow ${plan(acct(col.id).plan).name} plan<small>Remove this account\u2019s exception</small></span><kbd>0</kbd></button></div>` : ''}`);
  document.body.append(m);
  const b = anchor.getBoundingClientRect();
  const top = Math.min(b.bottom + 6, innerHeight - m.offsetHeight - 10);
  m.style.top = `${Math.max(10, top)}px`;
  m.style.left = `${Math.max(10, Math.min(b.left + b.width / 2 - 140, innerWidth - 290))}px`;
  m.addEventListener('click', (e) => { const t = e.target.closest('[data-set]'); if (!t) return; setCell(r, ci, t.dataset.set === 'inherit' ? null : +t.dataset.set); m.remove(); });
  ($('.on', m) ?? $('button', m)).focus();
  m.addEventListener('keydown', (e) => {
    const bs = $$('button:not([disabled])', m), i = bs.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { bs[(i + 1) % bs.length].focus(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { bs[(i - 1 + bs.length) % bs.length].focus(); e.preventDefault(); }
    if (e.key === 'Escape') { m.remove(); focusCell(); }
    e.stopPropagation();
    if (/^[0-4]$/.test(e.key)) { setCell(r, ci, e.key === '0' ? null : +e.key - 1); m.remove(); }
  });
}
function setCell(r, ci, v) {
  const c = M.capabilities[r], col = COLS[ci];
  if (v == null && col.kind !== 'account') return;
  if (v >= 2 && !c.actions.length) return toast(`${capName(c.id)} has no actions, so View is the most it can give.`);
  st.draft[c.id][col.id] = v;
  st.pending = st.pending.filter((k) => k !== `${c.id}|${col.id}`);
  st.focus = [r, ci];
  st.ruleCap = c.id;
  render();
  focusCell();
}
const focusCell = () => $(`.cell[data-r="${st.focus[0]}"][data-c="${st.focus[1]}"]`)?.focus();

// ---------- command palette ----------
function commands() {
  return [
    ...ROUTES.map((r) => ({ g: 'Go to', t: r.name, i: r.icon, k: `g ${r.key}`, run: () => (location.hash = r.id) })),
    ...M.people.map((p) => ({ g: 'Preview', t: `Preview as ${p.name}, ${role(p.role).name} at ${acct(p.account).name}`, i: 'eye', run: () => { st.person = p.id; location.hash = 'preview'; render(); } })),
    { g: 'Do', t: `Move "${capName('contain')}" to Enterprise only`, i: 'grid', run: () => { st.draft.contain.standard = 0; st.focus = [1, 0]; st.ruleCap = 'contain'; st.expoTab = 'matrix'; location.hash = 'exposure'; render(); } },
    { g: 'Do', t: 'Review impact of my draft', i: 'info', run: () => (changes().length ? impact() : toast('Your draft has no changes yet.')) },
    { g: 'Do', t: 'Verify the audit chain', i: 'shield', run: () => { location.hash = 'audit'; render(); verify(); } },
    { g: 'Do', t: 'Show packages per plan', i: 'package', run: () => { st.expoTab = 'packages'; location.hash = 'exposure'; render(); } },
    { g: 'Help', t: 'Keyboard shortcuts', i: 'keyboard', k: '?', run: help },
    { g: 'Help', t: 'Start the demo over', i: 'undo', run: () => { st = fresh(); location.hash = 'connect'; render(); } },
  ];
}
function palette() {
  let sel = 0, list = commands();
  openLayer(`<div class="pal" role="dialog" aria-modal="true" aria-label="Commands"><div class="q">${ic('search')}<input id="pq" placeholder="Jump to a screen, preview a customer, run a command" autocomplete="off" autofocus aria-label="Search commands"><kbd>Esc</kbd></div><ul id="pl" role="listbox"></ul></div>`, (L) => {
    const q = $('#pq', L), ul = $('#pl', L);
    const draw = () => {
      const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
      list = commands().filter((c) => words.every((w) => `${c.g} ${c.t}`.toLowerCase().includes(w)));
      sel = Math.min(sel, Math.max(0, list.length - 1));
      let g = '';
      setHTML(ul, list.length ? list.map((c, i) => `${c.g !== g ? `<div class="grp">${(g = c.g)}</div>` : ''}<li role="option" data-i="${i}" aria-selected="${i === sel}">${ic(c.i)}${esc(c.t)}${c.k ? `<small>${c.k}</small>` : ''}</li>`).join('') : '<div class="empty">Nothing matches.</div>');
      $('[aria-selected=true]', ul)?.scrollIntoView?.({ block: 'nearest' });
    };
    const run = (i) => { const c = list[i]; if (!c) return; closeLayer(); c.run(); };
    q.oninput = () => { sel = 0; draw(); };
    q.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, list.length - 1); draw(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
      if (e.key === 'Enter') run(sel);
    };
    ul.onclick = (e) => { const li = e.target.closest('li'); if (li) run(+li.dataset.i); };
    draw();
  });
}
function help() {
  const K = [['⌘K or /', 'Jump to anything'], ['?', 'This list'], ['g then c', 'Connect'], ['g then k', 'Capabilities'], ['g then m', 'Mapping review'], ['g then e', 'Exposure map'], ['g then p', 'Customer-eyes preview'], ['g then a', 'Audit'], ['n', 'Next step of the demo'], ['Arrows', 'Move in the exposure map'], ['1 to 4', 'Hidden, View, Approval, Act'], ['0', 'Account follows its plan'], ['Enter', 'Cell options'], ['Esc', 'Close']];
  openLayer(`<div class="modal" role="dialog" aria-modal="true" aria-labelledby="hk"><header><div class="grow"><h2 id="hk">Keyboard shortcuts</h2><p>Everything in the Studio works without a mouse.</p></div><button class="btn ghost sm" data-close aria-label="Close">${ic('x')}</button></header><div class="help">${K.map(([k, t]) => `<div><span>${t}</span><kbd>${k}</kbd></div>`).join('')}</div></div>`, (L) => ($('[data-close]', L).onclick = closeLayer));
}
let toastT;
function toast(msg, action, fn) {
  $('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  setHTML(t, `<span>${esc(msg)}</span>${action ? `<button>${esc(action)}</button>` : ''}`);
  if (action) $('button', t).onclick = () => { t.remove(); fn(); };
  document.body.append(t);
  clearTimeout(toastT);
  toastT = setTimeout(() => t.remove(), 6000);
}

// ---------- actions ----------
function connect() {
  if (st.connecting >= 0 && !st.connected) return;
  st.connected = false; st.connecting = 0; render();
  const tick = () => {
    st.connecting++;
    if (st.connecting >= M.connect.steps.length) {
      st.connected = true;
      if (!st.audit.some((e) => e.rule === 'studio:connect' && e.fresh)) st.audit.unshift({ t: '09:30', who: 'Theo Brandt', role: 'Developer', acct: 'Halvard', kind: 'studio', verb: 're-read', what: 'Halvard Security API 1.0.0: no contract changes', rule: 'studio:connect', decision: 'allow', fresh: true });
    } else setTimeout(tick, 420);
    if (route() === 'connect') render();
  };
  setTimeout(tick, 420);
}
function verify() {
  if (st.verified === 'running') return;
  st.verified = 'running'; render();
  let p = 0;
  const step = () => { p += 6; const bar = $('#prog'); if (bar) bar.style.width = `${Math.min(p, 100)}%`; if (p < 100) setTimeout(step, 40); else { st.verified = 'ok'; st.audit.forEach((e) => (e.fresh = false)); render(); } };
  step();
}

// ---------- render + events ----------
function render() {
  const keep = document.activeElement?.id;
  const scroll = scrollY;
  setHTML(document.body, shell());
  document.title = `${ROUTES.find((r) => r.id === route()).name} · Facet Studio`;
  scrollTo(0, scroll);
  if (keep && $(`#${keep}`)) { const el = $(`#${keep}`); el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); }
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('button,a,[data-explain]');
  if (!t) { if (!e.target.closest('.cellmenu')) $('.cellmenu')?.remove(); return; }
  const d = t.dataset;
  if (t.id === 'menu') { $('#app').classList.toggle('open'); return; }
  if (t.closest('.nav') || t.closest('.path')) $('#app')?.classList.remove('open');
  if (t.id === 'openPal') return palette();
  if (d.act === 'connect') return connect();
  if (d.src) { st.srcKind = d.src; return render(); }
  if (d.act === 'tech') { st.tech = !st.tech; return render(); }
  if (d.act === 'confident') { st.showConfident = !st.showConfident; return render(); }
  if (d.act === 'discard') { st.draft = clone(st.live); st.pending = []; return render(); }
  if (d.act === 'impact') return impact();
  if (d.act === 'verify') return verify();
  if (d.act === 'siem') return toast('Export goes to syslog or OpenTelemetry. Set up in M7b.');
  if (d.rename) return rename(d.rename);
  if (d.cap) { st.ruleCap = d.cap; st.focus = [M.capabilities.findIndex((c) => c.id === d.cap), 0]; }
  if (d.opt) { st.choice[d.opt] = d.v; return render(); }
  if (d.decide) {
    const x = M.review.find((y) => y.id === d.decide);
    st.review[x.id] = x.kind === 'sync' ? (st.choice[x.id].startsWith('Confirm') ? 'Confirmed: Alerts 1.1.0 drops "Info"' : 'Holding Alerts at 1.0.0') : `${x.component} uses ${st.choice[x.id]}`;
    st.audit.unshift({ t: '09:30', who: 'Lena Ortiz', role: 'PM', acct: 'Halvard', kind: 'studio', verb: 'decided', what: `${x.kind === 'sync' ? x.title : `${x.component}: ${x.where}`} → ${st.choice[x.id]}`, rule: 'studio:mapping-review', decision: 'allow', fresh: true });
    render();
    const left = M.review.filter((y) => !st.review[y.id]).length;
    if (!left) toast('All bindings confirmed. Next: decide who gets what.', 'Open the exposure map', () => (location.hash = 'exposure'));
    return;
  }
  if (d.undo) { st.review = Object.fromEntries(Object.entries(st.review).filter(([k]) => k !== d.undo)); return render(); }
  if (d.tab) { st.expoTab = d.tab; return render(); }
  if (d.rulecap) { st.ruleCap = d.rulecap; return render(); }
  if (t.classList.contains('cell')) { st.focus = [+d.r, +d.c]; st.ruleCap = M.capabilities[+d.r].id; render(); const c = $(`.cell[data-r="${d.r}"][data-c="${d.c}"]`); c.focus(); return cellMenu(+d.r, +d.c, c); }
  if (d.person) { st.person = d.person; return render(); }
  if (d.el) { st.element = d.el; return render(); }
  if (d.mode) { st.mode = d.mode; return render(); }
  if (d.af) { st.auditFilter = d.af; return render(); }
  if (d.try) return toast(`Preview only. For ${person(st.person).name} this ${t.querySelector('.pill') ? `asks a SOC lead to approve "${d.try}" on ${d.host}` : `runs "${d.try}" on ${d.host}`}, through the gateway.`);
  if (t.hasAttribute('data-explain')) return toast('Explain shows the approved business context: what the element is for and what each action really does.');
});
document.addEventListener('mouseover', (e) => {
  const c = e.target.closest('.cell');
  if (c && $('#explain')) setHTML($('#explain span'), explainCell(+c.dataset.r, +c.dataset.c));
});
document.addEventListener('input', (e) => { if (e.target.id === 'aq') { st.auditQ = e.target.value; render(); } });
function rename(id) {
  const h = $(`#h-${id}`);
  setHTML(h, `<input id="rn" value="${esc(capName(id))}" aria-label="New name">`);
  const i = $('#rn'); i.focus(); i.select();
  const done = (save) => { if (save && i.value.trim()) st.names[id] = i.value.trim(); render(); };
  i.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); };
  i.onblur = () => done(true);
}
let gPending = false;
document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA/.test(document.activeElement?.tagName);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return layer ? closeLayer() : palette(); }
  if (e.key === 'Escape') { if (layer || $('.cellmenu')) { closeLayer(); return; } $('#app')?.classList.remove('open'); return; }
  if (typing || layer || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); return palette(); }
  if (e.key === '?') return help();
  if (gPending) { gPending = false; const r = ROUTES.find((x) => x.key === e.key.toLowerCase()); if (r) location.hash = r.id; return; }
  if (e.key === 'g') { gPending = true; setTimeout(() => (gPending = false), 1200); return; }
  if (e.key === 'n') { location.hash = nextStep(route()).id; return; }
  if (route() === 'exposure' && st.expoTab === 'matrix' && document.activeElement?.classList.contains('cell')) {
    let [r, c] = st.focus;
    const mv = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (mv) { e.preventDefault(); r = Math.max(0, Math.min(M.capabilities.length - 1, r + mv[0])); c = Math.max(0, Math.min(COLS.length - 1, c + mv[1])); st.focus = [r, c]; $$('.cell').forEach((x) => { const on = +x.dataset.r === r && +x.dataset.c === c; x.classList.toggle('focus', on); x.tabIndex = on ? 0 : -1; }); focusCell(); setHTML($('#explain span'), explainCell(r, c)); return; }
    if (/^[1-4]$/.test(e.key)) return setCell(r, c, +e.key - 1);
    if (e.key === '0' || e.key === 'Backspace') return setCell(r, c, null);
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); return cellMenu(r, c, document.activeElement); }
  }
});
addEventListener('hashchange', () => { closeLayer(); render(); $('#page')?.focus?.(); scrollTo(0, 0); });
render();
}
