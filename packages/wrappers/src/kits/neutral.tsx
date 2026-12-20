// Facet's neutral kit for the element core: Mantine components themed by tokens, rendered inside the
// element's shadow root. Mantine's CSS is inlined and scoped there; its variables, colour scheme and
// portals (tooltips, modals) all stay inside the shadow root.
import mantineCss from '@mantine/core/styles.css?inline';
import { useState, type ReactNode } from 'react';
import { ApprovalInbox, FacetThemeProvider, NotAvailable, ResourceElement, type ApprovalState } from '@facet/ui';
import type { FacetTokens } from '@facet/tokens';
import { scopeCss, type NeutralApprovalsProps, type NeutralKit, type NeutralResourceProps } from '@facet/runtime/element';

const STATES: readonly ApprovalState[] = ['pending', 'approved', 'rejected', 'executed', 'failed', 'expired'];
/** Pending requests first, then the most recent; a short list, like an inbox. */
const INBOX_SIZE = 8;
const asState = (s: string): ApprovalState => (STATES as readonly string[]).find((x) => x === s) as ApprovalState | undefined ?? 'pending';

function Themed({ tokens, children }: { tokens: FacetTokens; children: ReactNode }): ReactNode {
  // The scheme attribute sits on a node inside the shadow root, where Mantine's selectors can see it.
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setRoot} className="facet-mantine" data-mantine-color-scheme={tokens.colorScheme}>
      {root === null ? null : (
        <FacetThemeProvider tokens={tokens} cssVariablesSelector=".facet-mantine" getRootElement={() => root} portalTarget={root}>
          {children}
        </FacetThemeProvider>
      )}
    </div>
  );
}

export function neutralKit(tokens: FacetTokens): NeutralKit {
  return {
    // Mantine's page-level rules (body colour, font) land on :host; the theme's variables live on
    // .facet-mantine, so the same rules are restated there.
    css: `${scopeCss(mantineCss)}\n.facet-mantine { color: var(--mantine-color-text); background: var(--mantine-color-body); font-family: var(--mantine-font-family); font-size: var(--mantine-font-size-md); line-height: var(--mantine-line-height); padding: 12px; border-radius: 8px; }`,
    Resource: ({ resource, body, decision, onAction }: NeutralResourceProps) => (
      <Themed tokens={tokens}>
        <ResourceElement
          resource={resource}
          body={body}
          policy={decision}
          confirmActions={false}
          onAction={(action, _kind, record) => onAction(action, record)}
        />
      </Themed>
    ),
    Approvals: ({ approvals, onDecide }: NeutralApprovalsProps) => (
      <Themed tokens={tokens}>
        <ApprovalInbox
          approvals={[...approvals]
            .sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.requestedAt.localeCompare(a.requestedAt))
            .slice(0, INBOX_SIZE)
            .map((a) => ({ ...a, status: asState(a.status), approvers: Array.isArray(a.approvers) ? (a.approvers as string[]) : [] }))}
          onDecide={onDecide}
        />
      </Themed>
    ),
    NotAvailable: ({ title, reason }) => (
      <Themed tokens={tokens}>
        <NotAvailable title={title} reason={reason} />
      </Themed>
    ),
  };
}
