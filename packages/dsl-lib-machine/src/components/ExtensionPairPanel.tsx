import React, { useState } from 'react';
import { ButtonAction, Collapsible, Notice, Spinner, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { pairSteps } from '../lib/signer/guide.js';
import { pairExtension } from '../lib/signer/pairing.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The extension answers but is not paired with THIS page address: nothing can be signed until the human pairs it in the extension window. The page only proposes
// the admin key (id and public key it pinned); the key id typed, the key file and the passphrase are all in the extension window, never here.

export interface AdminIdentity {
  adminKeyId: string;
  adminPublicKey: string;
}

/** The admin key this machine pinned, or the way to read it when the pairing is pressed (a dialog that has no policy context of its own). */
export type IdentitySource = AdminIdentity | (() => Promise<AdminIdentity>);

export interface ExtensionPairPanelProps {
  /** Absent: this dialog has no key to propose, the notice says so. */
  identity?: IdentitySource | undefined;
  origin?: string;
}

export function ExtensionPairPanel({ identity, origin = window.location.origin }: ExtensionPairPanelProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pair = () => {
    if (identity === undefined) return;
    setBusy(true);
    setError(null);
    Promise.resolve(typeof identity === 'function' ? identity() : identity)
      .then((who) => pairExtension(signerRoute.port(), who))
      .then(
      () => {
        setBusy(false);
        void signerRoute.check();
      },
      (e: unknown) => {
        setBusy(false);
        setError((e as Error).message);
      },
    );
  };
  return (
    <LabelledStack direction="block" testId="signer-unpaired">
      <VerticalStack gap="gap-2">
        <Notice variant="warning" label={`The Machine signer extension is installed but not paired with this page (${origin}). Nothing can be signed until you pair it.`} />
        <Collapsible title="How pairing works">
          <VerticalStack gap="gap-1">
            {pairSteps(origin).map((step) => (
              <LabelledStack as="p" direction="block" key={step}>
                <Text size="sm" text={step} />
              </LabelledStack>
            ))}
          </VerticalStack>
        </Collapsible>
        {identity === undefined && <Notice variant="warning" label="This dialog does not know the admin key of this machine, so it cannot propose it to the extension: reload the page and try again." />}
        {error !== null && <Notice variant="danger" label={error} />}
        <LabelledStack direction="block">
          {busy ? <Spinner size="sm" label="Waiting for the extension window..." /> : <ButtonAction label="Pair the extension" variant="primary" size="sm" disabled={identity === undefined} onClick={pair} />}
        </LabelledStack>
      </VerticalStack>
    </LabelledStack>
  );
}
