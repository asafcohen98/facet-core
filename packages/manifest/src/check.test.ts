// The contract check, against the demo company's real manifest and the billing API's own OpenAPI file.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { checkManifest, loadManifest } from './index';

const read = (p: string) => readFileSync(fileURLToPath(new URL(`../../../${p}`, import.meta.url)), 'utf8');
const manifest = loadManifest(read('config/manifest.billing.yaml'));
const specText = read('apps/billing-api/openapi.yaml');
const spec = (edit: (s: string) => string = (s) => s) => parse(edit(specText)) as unknown;
const messages = (s: unknown) => checkManifest(manifest, s).map((f) => `${f.path}: ${f.message}`);

describe('manifest contract check', () => {
  it('passes for the manifest and API as they are', () => {
    expect(checkManifest(manifest, spec())).toEqual([]);
  });

  it('fails closed when the backend starts returning a new field', () => {
    expect(messages(spec((s) => s.replace('internal_note: { type: string }', 'internal_note: { type: string }\n        tax_id: { type: string }')))).toEqual([
      'widgets.invoices.fields: listInvoices returns tax_id, which the manifest neither maps nor withholds: decide who may see it',
    ]);
  });

  it('names a renamed field, a removed operation, and an input the backend no longer takes as sent', () => {
    const drifted = spec((s) => s
      .replace('contact_email: { type: string }', 'billing_email: { type: string }')
      .replace('operationId: getCredits', 'operationId: getCustomerCredits')
      .replace('amount: { type: number }\n        reason: { type: string, maxLength: 200 }', 'amount: { type: string }\n        reason: { type: string, maxLength: 200 }'));
    expect(messages(drifted)).toEqual([
      'widgets.invoices.fields.contact_email: listInvoices does not return contact_email (renamed or removed?)',
      'widgets.invoices.fields: listInvoices returns billing_email, which the manifest neither maps nor withholds: decide who may see it',
      'widgets.invoices.actions.refund.input.amount: createRefund expects amount as string, the manifest sends a number',
      'widgets.credits.source: getCredits is not an operation of the backend (no operationId getCredits)',
    ]);
  });

  it('names a field the backend now requires that the action never sends', () => {
    expect(messages(spec((s) => s.replace('required: [amount]', 'required: [amount, currency]')))).toEqual([
      'widgets.invoices.actions.refund.input: createRefund requires currency, which the action never sends',
    ]);
  });

  it('names a picker option the backend does not take, and a switch the backend takes as text', () => {
    const drifted = spec((s) => s
      .replace('kind: { type: string, enum: [goodwill, outage, billing_error], description', 'kind: { type: string, enum: [goodwill, outage], description')
      .replace('notify_customer: { type: boolean, description', 'notify_customer: { type: string, description'));
    expect(messages(drifted)).toEqual([
      'widgets.credits.actions.issue_credit.input.kind: issueCredit does not take billing_error for kind',
      'widgets.credits.actions.issue_credit.input.notify_customer: issueCredit expects notify_customer as string, the manifest sends a boolean',
    ]);
  });
});
