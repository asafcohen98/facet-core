import { useState } from 'react';
import { Button, InlineLoading, Modal } from '@carbon/react';

export interface ActionButtonProps {
  /** Text on the button. */
  label: string;
  /** Visual weight. Use "danger" for actions that disrupt users or cannot be undone. */
  tone?: 'primary' | 'secondary' | 'danger' | 'ghost';
  /** Shows a spinner and blocks clicks while the action runs. */
  busy?: boolean;
  /** Disables the button. */
  disabled?: boolean;
  /** Why the button is disabled, shown as a tooltip. */
  disabledReason?: string;
  /** When set, the user must confirm in a dialog showing this message before onTrigger fires. */
  confirmMessage?: string;
  /** Fired when the user triggers (and, if required, confirms) the action. */
  onTrigger?: () => void;
}

/** Halvard's standard action button, with an optional confirmation step. */
export function ActionButton({ label, tone = 'primary', busy = false, disabled = false, disabledReason, confirmMessage, onTrigger }: ActionButtonProps) {
  const [confirming, setConfirming] = useState(false);
  const fire = () => {
    setConfirming(false);
    onTrigger?.();
  };
  const click = () => (confirmMessage ? setConfirming(true) : fire());

  return (
    <>
      <Button
        kind={tone === 'danger' ? 'danger' : tone}
        size="md"
        disabled={disabled || busy}
        onClick={click}
        title={disabled && disabledReason ? disabledReason : undefined}
      >
        {busy ? <InlineLoading description={label} /> : label}
      </Button>
      {confirmMessage ? (
        <Modal
          open={confirming}
          danger={tone === 'danger'}
          size="sm"
          modalHeading={label}
          primaryButtonText={label}
          secondaryButtonText="Cancel"
          onRequestClose={() => setConfirming(false)}
          onRequestSubmit={fire}
        >
          <p>{confirmMessage}</p>
        </Modal>
      ) : null}
    </>
  );
}
