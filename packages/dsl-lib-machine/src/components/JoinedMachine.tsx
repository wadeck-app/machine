import React from 'react';
import { ButtonAction, Card, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { ApproveRow } from '../lib/approveFlow.js';
import { joinCommand, type IntroductionCandidate } from '../lib/introductionFlow.js';
import { CommandNotice } from './CommandNotice.js';

interface JoinedMachineProps {
  candidate: IntroductionCandidate;
  address: string | undefined;
  /** What the machine sent, as the module lists it; undefined while it is read or when it could not be. */
  row: ApproveRow | undefined;
  rowProblem: string | undefined;
  /** An approval or a rejection is open: its own region has the buttons. */
  deciding: boolean;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
}

export function JoinedMachine({ candidate, address, row, rowProblem, deciding, busy, onApprove, onReject }: JoinedMachineProps) {
  return (
    <VerticalStack as="section" ariaLabel={`${candidate.name} joined`}>
    <Card padding="sm" header={<Text weight="semibold" text={`${candidate.name} joined`} />}>
      <VerticalStack gap="gap-1">
        <Text size="sm" text={`Connected from ${candidate.address}${candidate.hostname === '' ? '' : ` (${candidate.hostname})`} with the right PIN.`} />
        {candidate.status === 'pending' && candidate.connected && (
          <VerticalStack gap="gap-2">
            {/* The code is not comparable before the signature: the new machine learns the admin key from the approval, and shows its code only then. */}
            <Text size="sm" text={`After you sign, a security code appears here and on ${candidate.name}: compare the two.`} />
            <Text tone="muted" size="sm" text="Not approved yet: this machine trusts it only after you approve it." />
            {rowProblem !== undefined && <CommandNotice variant="warning" label={rowProblem} />}
            {row !== undefined && row.problems.length > 0 && <CommandNotice variant="warning" label={`Cannot be approved: ${row.problems.join('; ')}. Reject it, then open a new window.`} />}
            {!deciding && (
              <HorizontalStack gap="gap-2" align="items-center" wrap>
                {row !== undefined && row.problems.length === 0 && <ButtonAction label="Approve" variant="primary" size="sm" disabled={busy} onClick={onApprove} />}
                <ButtonAction label="Reject" variant="secondary" size="sm" disabled={busy} onClick={onReject} />
              </HorizontalStack>
            )}
          </VerticalStack>
        )}
        {candidate.status === 'pending' && !candidate.connected && (
          <CommandNotice variant="default" label={`Its connection ended, nothing was decided. Ask it to run ${address === undefined ? '`machine join --via <address>`' : `\`${joinCommand(address)}\``} again with the same PIN.`} />
        )}
        {candidate.status === 'approved' && <Text size="sm" text="Approved: it finishes on the new machine once its security code is confirmed there." />}
        {candidate.status === 'rejected' && <Text size="sm" text="Rejected: it has to start again with a new window." />}
      </VerticalStack>
    </Card>
    </VerticalStack>
  );
}
