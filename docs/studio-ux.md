# Facet Studio: UX design (M7a)

Status: **approved** (Dec 20, 2026: Asaf chose to go ahead without a separate review). M7b builds from these mocks.
Clickable mocks: `apps/studio/mock/` (React + shadcn/ui, see its README).

## Direction after Asaf's feedback (Dec 20, night)
Asaf's words: the user flow was not clear, the product read as a cyber tool rather than a GenUI product, the
POC did not show a real use case on a real open-source SaaS product, and the look should be shadcn with an aqua
primary and a proper logo. The mocks were rebuilt accordingly:

- **The flow is the product's, not a security workflow:** Connect → Generate → Control → Embed. The Overview
  shows these four steps with their state, so a first-time viewer understands the product in one screen.
- **Real products first.** DefectDojo 3.6.100 (open-source vulnerability management, 371 operations, 33 real
  findings) and Wazuh 5.0.0 (open-source security platform, 100 operations, 22 real agents) are shown as
  connected sources, with elements rendered from their real API responses (`specs/recordings/`). Halvard stays
  as the fictional vendor that brings its own React components, which is what the binding review and the
  per-tier access demo need.
- **Navigation:** Build (Overview, Sources, Elements, Needs review), Control (Access), Ship (Embed and preview,
  Activity). Elements have a detail page with Preview, Bindings or Fields, Context and Embed code.
- **Look:** shadcn/ui components (zinc neutrals, hairline borders, 10 px radius) with an aqua primary; new logo:
  a cut stone in aqua shades ("one API, many faces"). This differs from CLAUDE.md, which names Mantine for the
  Studio. M7b should either build the Studio with shadcn/ui or theme Mantine to match; this is an open decision.

The rest of this document (personas, jobs, screen states) still holds; screen names map as: Connect → Sources,
Capabilities and Exposure map → Access, Mapping review → Needs review, Customer-eyes preview → Embed and preview,
Audit → Activity.

## The one idea
The Studio is where a security vendor's product manager **packages what their product can do** for each
customer tier, role and account, and **sees exactly what each customer gets**, without reading a spec, YAML or
code (principle 8). Everything else in the Studio exists to make that moment trustworthy:
Connect and Mapping make the elements real, Impact makes a change safe, Audit makes it provable.

The demo path ties it together in one line across the top of every screen:
**Connect → Map → Package → Preview → Prove.**

## Personas

| Persona | Who (demo) | Comes to the Studio | Success looks like | Must never have to |
|---|---|---|---|---|
| **Vendor PM** (primary) | Lena Ortiz, product manager at Halvard Security | Weekly, and whenever sales or a big customer asks "can tier X do Y?" | Answers "who can do what" in seconds, ships a packaging change without a ticket to engineering, and shows the customer's view to sales | Read an endpoint, a JSON file or a YAML policy |
| **Vendor developer** (one-time setup) | Theo Brandt, platform engineer at Halvard | Once, to connect the spec and component library; again only if a connection breaks | Connected in under 5 minutes, then never paged for UI glue | Hand-write a binding or maintain embeds after a release |
| **Vendor security lead** (approver) | Ruth Okonkwo, head of product security at Halvard | When a change widens what customers can do, and for audits | Sees what a change opens up, to whom, before it goes live; can prove every decision later | Trust a change she cannot see, or a log she cannot verify |

Customer-side people appear only **inside the preview** (they never use the Studio): Ana (analyst, Acme Bank),
Sam (SOC lead, Acme Bank), Max (MSSP partner working Acme Bank's incidents) and Bea (SOC lead, Borealis Credit
Union). Acme Bank is on **Enterprise**, Borealis Credit Union on **Standard** (as seeded in M3b).

## Jobs to be done

PM
1. *When sales asks what a Standard customer gets*, I want to see the whole offer on one screen, so I can answer
   on the call.
2. *When we decide a capability is premium*, I want to move it to a tier in one click and know who loses it, so
   I don't surprise a customer.
3. *Before I promise a customer anything*, I want to see their screen as they will see it, on every surface they
   use, so I know the answer is true.
4. *When an MSSP partner works a customer's incidents*, I want to hide people data and crown-jewel hosts from
   them without hiding the whole feature.
5. *When the API changes*, I want to confirm only what Facet could not decide on its own, in business words.

Developer
6. *When I connect our API once*, I want to point at the spec and the component library and be done.
7. *When Facet is unsure how a field feeds a component*, I want it to ask me, visually, on the component.

Security lead
8. *When a change widens access or enables a destructive action*, I want to approve it before it goes live.
9. *When an auditor or a customer asks who did what*, I want a plain-language log I can prove was not altered.

## Information architecture

```
Studio (one vendor: Halvard Security)
├── Connect            developer, once
├── Capabilities       what the product can do, named in business words
├── Mapping review     only what Facet is unsure about, shown on the component
├── Exposure map       capabilities × audiences, plus Packages (per-tier view)
│     └── Impact before change   (a step of saving, not a page)
├── Customer-eyes preview        audience × surface
└── Audit              plain-language log + chain verification
```

Global, on every screen:
- **Demo path** stepper (Connect, Map, Package, Preview, Prove) with the current step and a "Next" button.
- **Command palette** (`⌘K` / `Ctrl K`, or `/`): jump to any screen, capability, audience or account, and run
  common commands ("Preview as Bea", "Verify audit chain").
- **Keyboard**: `g` then `c`/`k`/`m`/`e`/`p`/`a` goes to a screen; `?` lists shortcuts; `Esc` closes any layer.
  The Exposure map is fully keyboard-driven (arrows move, `1`-`4` set a cell, `Enter` opens a cell).
- **Unsaved changes bar**: exposure edits collect as a draft. The bar shows the count and "Review impact".
  Nothing reaches customers until the draft is published.
- Words: business capabilities ("Contain a host"), never endpoints. Technical details exist, behind a toggle.

## Screens and their states

Each screen lists the states the M7b build must implement. "Empty", "loading", "error" and "partial" are not
optional: they are where trust is won or lost.

### 1. Connect (developer, once)
Purpose: point Facet at the API spec and the component library. Done.
- Fields: spec URL or file (OpenAPI 3.x or an MCP server), component library (npm package, git ref, or "none:
  use Facet's neutral elements"), upstream base URL and the credential reference (stored server-side, never shown
  again).
- After "Connect", a live read-out replaces the form: operations read, resources found, components found,
  contracts extracted, bindings proposed. Each line ticks as it completes.
- Result (Halvard): 12 operations → 4 resources (Hosts, Alerts, Vulnerabilities, Users) and 4 actions; 4
  components (HostsTable, AlertFeed, RiskCard, ActionButton); 22 bindings proposed, **20 confident, 2 for
  review**; sync watching both for changes.
- States: **empty** (first visit: two inputs and why each matters), **reading** (per-step progress), **connected**
  (summary + "Hand over to your PM" link that copies the Studio invite), **partial** (spec read but library not
  found: continue with neutral elements, or retry), **error** (spec not reachable / not OpenAPI / auth failed:
  says which, with the exact fix), **sync status** (last checked, next check, last change absorbed).

### 2. Capabilities
Purpose: what the product can do, in plain English, which the PM can rename.
- Facet groups operations into capabilities, each with a verb-first name, the elements it uses and its actions:
  - **See your fleet**: Hosts list and detail (read).
  - **Contain a host**: Isolate host, Release host (destructive, reversible).
  - **Triage alerts**: Alerts list and detail, Resolve alert.
  - **Patch queue**: Vulnerabilities list and detail (read).
  - **Respond to account compromise**: Users list and detail, Revoke sessions (destructive).
- Each card shows: plain-language purpose (from the approved manifest), risk chips (Destructive, Reversible,
  Touches personal data), the components it renders with, and the manifest version.
- Rename inline (`Enter` to save, `Esc` to cancel). The name is what customers' AI assistants see too.
- "Technical details" toggle reveals operations (`POST /hosts/{id}/isolate`) for the developer; off by default.
- States: **empty** (nothing connected: link to Connect), **unclassified** (a capability with fields nobody has
  classified yet: they stay hidden everywhere until classified, M3b rule), **draft** (generated, not approved:
  cannot be exposed), **approved**.

### 3. Mapping review
Purpose: confirm only what Facet is unsure about, **on the component, never as JSON**.
- Header: "Facet bound 20 of 22 fields on its own. 2 need you." plus any contract-sync item.
- Each item shows the vendor's own component rendering live data, with the uncertain part outlined, Facet's
  proposal, its confidence and why (in words: "the only item action on Alerts"), and two or three alternatives.
  Choices: **Accept**, **Choose another field**, **Leave empty**.
- Halvard items:
  - AlertFeed "acknowledge" button → **Resolve alert** (55%: "the only action on an alert; verbs differ").
  - RiskCard caption ← **OS** (37%: "descriptions overlap weakly"). Alternatives: Owner, IP, Leave empty.
  - Sync item (M4b): **Halvard no longer sends the alert severity "informational"**, which AlertFeed shows as
    "Info". Until confirmed, alerts stay on version 1.0.0 for every embed.
- "Show confident bindings" reveals the other 20 with their confidence, for the curious.
- States: **all clear** (celebratory empty state: "Nothing needs you. Facet will ask when a contract
  changes."), **items waiting**, **decided** (undo for 10 s, then recorded in Audit), **held version** (what
  embeds keep receiving until a decision).

### 4. Exposure map (the centre of the Studio)
Purpose: who can see and do what, per capability, per audience.
- A matrix: rows are capabilities, columns are audiences grouped as **Plans** (Standard, Enterprise), **Roles**
  (Analyst, SOC lead, MSSP partner, Auditor) and **Accounts** (Acme Bank, Borealis Credit Union, as overrides).
- Each cell is one of four levels, with a colour and a glyph so it reads without colour:
  **Hidden** (–), **View** (eye), **Act with approval** (hand + check), **Act** (bolt).
  Cells that inherit (an account inherits its plan) show the inherited level in a lighter style.
- Effective access is the most restrictive of plan, role and account (deny wins, principle 3); hovering a cell
  explains the result in one sentence ("Max can view hosts but owner names are masked").
- Clicking a cell opens a small menu with the four levels and, for capabilities with actions, the approver
  ("SOC lead approves"). Destructive actions cannot be set to **Act** without a security lead's approval: the
  option says so.
- **Field rules** (side panel per capability): "Hide **owner** from MSSP partners", "Leave out **tier-0** hosts for
  MSSP partners", "Standard plan shows up to 25 hosts", "Export to CSV: Enterprise SOC leads". Written as
  sentences with the editable words underlined. These are the M3b manifest rules in words.
- **Packages** tab: one column per plan, listing the capabilities each includes and how ("Contain a host: with
  approval"), so sales can read the offer. Moving a capability between plans here is the same edit.
- States: **empty** (no approved capabilities yet), **clean**, **draft changes** (changed cells marked with a dot;
  bar at the bottom), **conflict** (an account override broader than its plan: flagged, not allowed for
  destructive actions), **needs approval** (a change that widens a destructive action waits for the security
  lead), **published**.
- Compiles to the manifests' policy blocks and `policy.yaml`; the PM never sees either.

### 5. Impact before change (a step, not a page)
Purpose: before saving, show who this touches and how much they use it.
- Opens from "Review impact" in the draft bar, and before any publish.
- For each change: sentence ("Contain a host: Standard plan from Act with approval to Hidden"), accounts
  affected (Borealis Credit Union), people by role, active embeds by surface, uses in the last 30 days, open
  approval requests that would be cancelled, and what the customer will see ("the Isolate and Release buttons
  disappear; hosts stay visible").
- A **Preview as…** link per affected audience opens the Customer-eyes preview in "draft" mode.
- Publish needs a note; widening changes route to the security lead.
- States: **narrowing** (publish now), **widening** (sent for approval, shows approver), **no impact** (nobody
  uses it yet), **telemetry unavailable** (says so; publishing is still allowed, with a warning).

### 6. Customer-eyes preview
Purpose: see exactly what one audience gets, on every surface, live.
- Pick an audience in one line: account → person/role (tier follows the account): "Borealis Credit Union ·
  Bea · SOC lead · Standard".
- Three surfaces side by side (stacked on a phone): **Customer web app** (React), **Plain HTML page**, **AI
  assistant** (MCP App). The same element, the same policy, three renderings.
- A **Draft / Live** switch shows the unpublished exposure draft next to what customers have now. The demo
  moment: with the draft, Bea's Isolate button is gone in all three surfaces.
- A "Why does Bea see this?" panel lists every rule that shaped the view, in words, each linking to its cell or
  field rule.
- States: **allowed**, **masked** (masked values show •••••• and a "Some fields masked" chip), **scoped** (rows
  left out, with the count, never the rows), **capped** (plan row limit reached), **not available** (the element
  refuses to render, with the reason the customer would see), **surface refused** (e.g. Users never renders in AI
  assistants), **approval pending** (button shows "Needs approval").

### 7. Audit
Purpose: every decision and action in plain language, provably unaltered.
- One line per entry: who, what, on what, decided by which rule, when. Rules link back to the cell or field rule
  that made them. PM changes (exposure edits, mapping decisions) appear here too.
- Filters: Actions / Renders / Studio changes / Everything, by account, by person. Search.
- **Verify chain**: checks every entry's hash against its predecessor, per tenant, and shows the result with the
  head hash. Export to SIEM (syslog, OpenTelemetry) as a secondary action.
- States: **empty** ("Nothing has happened yet; the first render will appear here"), **verifying** (progress),
  **verified**, **broken chain** (red, the first entry that does not match, and what to do), **filtered empty**.

## Visual and interaction principles
- Built on Facet's own tokens (`packages/tokens/tokens/facet.tokens.json`): indigo accent, 6 px radius, Inter.
  Customer previews render the vendor's own components (Carbon look for Halvard) inside a frame, so the Studio's
  look and the customer's look never mix.
- **The facet glyph** is the Studio's one signature element. Each exposure level is a cut stone with more of its
  faces lit: **Hidden** is a dashed outline, **View** lights two faces, **Act with approval** three, **Act** all four.
  The colour also changes (grey, teal, amber, indigo), so the level reads in colour, shape and words. Inherited
  levels draw with faded faces. The same glyph appears wherever a level does: matrix cells, packages, the
  "access at a glance" row of glyphs per plan and per person, the preview, the impact step and the logo.
- Everything around the glyph stays quiet: no badges or pill backgrounds for levels, no shadows on in-page
  cards (only on floating layers), no arrows inside buttons, one motion moment (the Connect read-out).
- Fast: every screen renders from local state; edits are instant and reversible; no spinners for local work.
- Keyboard-first, mouse-friendly, touch-sized (44 px targets) on a phone. Visible focus everywhere.
- Every number on screen is clickable down to its source (a count of embeds opens the list).
- English-first; layouts leave room for longer strings and RTL.

## The investor path through the mocks (about 2 minutes)
1. **Connect**: press Connect; the read-out ticks to "22 bindings, 2 for review".
2. **Mapping review**: accept "Resolve alert", change the RiskCard caption to Owner or leave OS.
3. **Exposure map**: move "Contain a host" to **Enterprise only** (Standard → Hidden). Review impact: Borealis
   Credit Union, its active embeds and uses. Publish.
4. **Preview**: Borealis · Bea · Standard: the Isolate button is gone in the web app, the HTML page and the AI
   assistant. Switch to Acme · Max: owners masked, tier-0 hosts left out.
5. **Audit**: the exposure change is the newest entry; Verify chain.

Note: the mocks start with "Contain a host" available to Standard with approval, so step 3 has something to
move. The approved M3b manifest already limits containment to Enterprise; the live demo in M7b should start from
a seeded "before" state.

## Open questions for review
1. **Roles vs plans in one matrix, or two tabs?** The mock shows both in one wide matrix (deny wins). Two tabs is
   simpler to read but hides the interaction. Which do PMs understand faster?
2. **Account overrides**: allow overrides broader than the plan (a paid add-on for one customer), or only
   narrower? The mock allows narrower freely and broader only for non-destructive capabilities.
3. **"Act" for destructive actions**: should it exist at all, or is approval mandatory for isolate/revoke? The
   mock lets the security lead approve it as an exception.
4. **Capability names in AI assistants**: the PM's rename also renames the MCP tool. Good, or keep tool names
   stable and rename only the label?
5. **Impact numbers** need gateway telemetry (uses per element per tenant). That counter does not exist yet;
   M7b adds it or the Impact step ships with accounts and embeds only.
6. **Who publishes?** PM alone for narrowing changes; security lead for widening ones. Is that the split
   vendors expect?
