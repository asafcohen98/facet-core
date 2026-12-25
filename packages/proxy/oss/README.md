# Cordon against real open-source products

`harness.ts` runs one product case: it reads the product's API description (`auto`, a URL or a file),
drafts a manifest, checks it against the API, then renders the widget as three people (one who may act,
one who may only read, one with no access), runs one action, reads the record again to see the change
landed, and verifies the activity log.

```sh
cd packages/proxy && npx tsx oss/harness.ts oss/cases/petclinic.json
```

`${NAME}` in a case is read from the environment, for local test tokens. The products themselves run in
Docker or from their own source, outside this repository. `.github/workflows/oss-e2e.yml` runs PetClinic,
Gitea and PetClinic's Angular front end as a widget, by hand only.

| Case | Product | What it covers |
| --- | --- | --- |
| petclinic | Spring PetClinic REST | OpenAPI 3.1 found by `auto` |
| gitea | Gitea | Swagger 2.0, records under an owner and a repository |
| medusa | Medusa admin API | `allOf` lists and bodies, `{ product: ... }` envelopes |
| medusa-store | Medusa Store API | a second API with its key in `x-publishable-api-key`, nothing about who asks |
| stripe | stripe-mock with Stripe's OpenAPI | a third party that takes form fields only |
| saleor | Saleor | GraphQL by introspection, payload mutations with their own errors |
