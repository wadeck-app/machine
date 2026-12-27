import React, { useEffect, useState } from 'react';
import { ButtonAction, Checkbox, Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import { finalCode } from '@wadeck-app/machine-webcrypto';
import { SecurityCodeCompare } from './forks/SecurityCodeCompare.js';

export interface FinalCodeDisplayProps {
  /** Candidate identity public key, unpadded base64url. */
  candidatePublicKey: string;
  /** Public key of the admin key that signs the registration, unpadded base64url. */
  adminPublicKey: string;
  /** The candidacy random, unpadded base64url (16 bytes). */
  random: string;
  /** Called once the admin has ticked that both machines show the same code and pressed the button. */
  onConfirm?: () => void;
}

type Computed = { state: 'pending' } | { state: 'ready'; code: string } | { state: 'error'; message: string };

/**
 * The security code (decision 55: the final code, 25 digits in five groups), recomputed in the page, to compare with the code shown on the candidate machine before
 * the candidate pins the admin key. Only public values are involved.
 *
 * @registryCategory atomic
 * @registryTags verification code enrollment
 */
export function FinalCodeDisplay({ candidatePublicKey, adminPublicKey, random, onConfirm }: FinalCodeDisplayProps) {
  const [computed, setComputed] = useState<Computed>({ state: 'pending' });
  const [same, setSame] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setComputed({ state: 'pending' });
    setSame(false);
    finalCode(candidatePublicKey, adminPublicKey, random).then(
      code => {
        if (!cancelled) {
          setComputed({ state: 'ready', code });
        }
      },
      (e: unknown) => {
        if (!cancelled) {
          setComputed({
            state: 'error',
            message: `Cannot compute the security code: ${(e as Error).message}. Reload the candidacy list; if it persists the relay sent a malformed candidacy, reject it.`,
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [candidatePublicKey, adminPublicKey, random]);

  if (computed.state === 'error') {
    return <Notice variant="danger" label={computed.message} />;
  }
  if (computed.state === 'pending') {
    return <Notice variant="default" label="Computing the security code..." />;
  }
  return (
    <VerticalStack gap="gap-3">
      {/* The code is drawn by the fork (large monospace, five columns) and carries the instruction to compare it with the candidate machine. */}
      <SecurityCodeCompare code={computed.code} name="the candidate machine" />
      <Checkbox checked={same} onChange={e => setSame(e.target.checked)} label="Both machines show the same code" />
      <ButtonAction label="Codes match, continue" variant="primary" disabled={!same} onClick={() => onConfirm?.()} />
    </VerticalStack>
  );
}
