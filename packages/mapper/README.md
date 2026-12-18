# @facet/mapper

Proposes how a spec resource feeds a component: `mapping.json` with field→prop bindings, value
transforms, event→action bindings, and a confidence (0–1) and reasons for each. Build time only: the
runtime reads the approved file with deterministic code (principle 1).

```bash
pnpm mapping:generate specs/halvard.json config/components/halvard/contracts.json \
  config/mappings/halvard/mapping.json hosts:HostsTable alerts:AlertFeed hosts:RiskCard [--model]
pnpm mapping:eval [--verbose]
```

## Stages
1. **Heuristics** (`heuristics.ts`, deterministic). For every compatible field/prop pair: name similarity
   (camelCase/snake/dotted paths, stemming, a short generic synonym list in `text.ts`), IDF-weighted
   description similarity, and a type gate. Transforms: enum value maps (same value → documented in the
   description → only value left → same position), enum → boolean (a value named like the prop), date
   normalisation, number → label bands, number → text; nested fields are flattened by path (`os.name`).
   Greedy one-to-one assignment; confidence falls when a close runner-up exists. Events bind to **item**
   actions only (verb and description match; the only item action gets a low-confidence floor) and carry
   the record id. Secret-looking fields are never candidates.
2. **Model** (`model.ts`, optional, build time). Only targets and events below the review threshold (0.6)
   or unbound are sent, with the **schema only**: `schemaOnly()` copies an allowlist of keys (path, type,
   format, enum, required, description) and the component contract. There is no parameter for data. The
   answer is structured output validated by zod (`Suggestions`), then re-checked: open targets only,
   existing fields only, compatible types, complete enum maps, item actions only. Confidence is capped at
   0.9. Model: `FACET_MODEL`, default `claude-sonnet-5-5`; credentials from `ant auth login` or
   `ANTHROPIC_API_KEY`.
3. **Human review** in the Studio (M7). Every binding carries `stage`, `confidence` and `reasons`;
   `review` lists what falls below 0.6.

## Evaluation
`eval/labels.json` holds hand-labelled bindings for the Halvard components (from the vendor UI's README)
plus one **held-out** pair from another vendor's spec (Wazuh agents → HostsTable), including targets that
must stay unbound. `pnpm mapping:eval` prints precision and recall per stage and split, with ablations,
and fails under 80%. Stage 2 runs with `FACET_EVAL_MODEL=1` and credentials.

| Run (27 labelled bindings, 4 pairs) | Precision | Recall | To review |
|---|---|---|---|
| Stage 1, names only | 93.8% | 55.6% | 2 |
| Stage 1, names + descriptions | 94.7% | 66.7% | 6 |
| Stage 1, full | 100% | 100% | 3 |
| Stage 1 + 2 | not measured yet (no model credentials in this environment) | | |

Caveat: the set is small and the synonym list was written with it in view, so these numbers will not hold
for arbitrary component libraries.

## Guarantee: no data reaches the model
`model.test.ts` runs stage 2 on five Halvard pairs with a recording fake and fails if any of the 3,461
distinct values in the seeded Halvard data (hostnames, IPs, emails, ids, alert text, the prompt-injection
alert) appears in a request. It also checks that spec `examples` and `default` values never cross and
that field views contain only allowlisted keys.
