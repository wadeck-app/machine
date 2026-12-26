import React, { useEffect, useRef, useState } from 'react';
import { adminKeyHint, signRegistration, unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { ButtonAction, type FieldSecretHandle, Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { PassphraseRow } from './PassphraseRow.js';
import { UnlockedKeyBar } from './UnlockedKeyBar.js';
import { useAdminKey } from './useAdminKey.js';
import { useSignerRoute } from './useSignerRoute.js';
import { LabelledStack } from './forks/LabelledStack.js';

// Where the secrets live (decision D25): the passphrase only in the input element, read at submit and cleared at once; the
// unlocked key only in the module-level holder (adminKeyHolder, decision 92), as a NON-EXTRACTABLE CryptoKey, shared with the Allow flows. Neither goes
// through $setVar, $publishOutput, a URL, a prop callback or an Error message. onUnlocked hands over the public key id and an isLocked probe, never the key.

type RegistrationBody = Parameters<typeof signRegistration>[0];
type SignedRegistration = Awaited<ReturnType<typeof signRegistration>>;

export interface PassphraseSignerProps {
  /** Where the encrypted admin key file is read (GET). The file is encrypted: it is not a secret by itself. */
  keyFileUrl: string;
  /** Reads the file at `keyFileUrl` and answers its text (a GET handler of the view: the component makes no request itself). */
  readKeyFile: (url: string) => Promise<string>;
  /** The registration to sign once unlocked. */
  registration: RegistrationBody;
  /** How long the key stays unlocked, in seconds. Absent: the person's choice "Keep unlocked for" (default 5 minutes; with "Ask every time", the key is locked right after the signature). */
  unlockSeconds?: number;
  /** Called with the signed registration. Signing never leaves the page: posting the result is the caller's job. */
  onSigned?: (signed: SignedRegistration) => void;
  /** Called after an unlock, with the public identity of the key and a probe of its lock state. */
  onUnlocked?: (info: { keyId: string; publicKey: string; isLocked: () => boolean }) => void;
}

/** "Ask every time" still needs the key between the Unlock and the Sign click of this component: it is kept this long, and locked after the signature. */
const ASK_WINDOW_MS = 5 * 60_000;

/** Reads the key file through the handler of the view; the failure says where and what to check. */
async function readKeyFile(read: PassphraseSignerProps['readKeyFile'], url: string): Promise<string> {
  let file: unknown;
  try {
    file = await read(url);
  } catch (e) {
    throw new Error(`Cannot read the admin key file at ${url}: ${(e as Error).message}. Check that the machine daemon and app-core are running, that this machine holds the admin key (machine admin init) and that the module is up to date.`);
  }
  if (typeof file !== 'string') {
    throw new Error(`Cannot read the admin key file at ${url}: the handler answered ${typeof file}, not the text of the file. Make the readKeyFile handler of the view return the body as text.`);
  }
  return file;
}

/**
 * Unlocks the admin key with a passphrase typed in the page and signs a registration with it, in the browser.
 * The key is wiped on "Lock now", when the idle time runs out and when the page goes. Unmounting the component does NOT lock it (decision 92).
 *
 * @registryCategory composite
 * @registryTags passphrase signing admin
 */
export function PassphraseSigner({ keyFileUrl, readKeyFile: read, registration, unlockSeconds, onSigned, onUnlocked }: PassphraseSignerProps) {
  const passphraseInput = useRef<FieldSecretHandle>(null);
  const { unlocked } = useAdminKey();
  const viaExtension = useSignerRoute().enabled;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | undefined>(undefined);

  // The hint is stored in clear in the key file: shown before the passphrase is typed. A file that cannot be read says so now, not at the unlock.
  useEffect(() => {
    let cancelled = false;
    readKeyFile(read, keyFileUrl).then(
      (file) => {
        try {
          if (!cancelled) {
            setHint(adminKeyHint(file));
          }
        } catch (e) {
          if (!cancelled) {
            setError((e as Error).message);
          }
        }
      },
      (e: unknown) => {
        if (!cancelled) {
          setError((e as Error).message);
        }
      },
    );
    return () => {
      cancelled = true;
    };
    // `read` is a handler of the page: a new identity per render must not read the file again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyFileUrl]);

  const unlock = async () => {
    const passphrase = passphraseInput.current?.read() ?? '';
    if (passphrase === '') {
      setError('Enter the admin passphrase to unlock the key.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const file = await readKeyFile(read, keyFileUrl);
      const key = await unlockAdminKey(file, passphrase, { extractable: false });
      const ms = unlockSeconds !== undefined ? unlockSeconds * 1000 : adminKeyHolder.keepChoice() === 'ask' ? ASK_WINDOW_MS : undefined;
      adminKeyHolder.hold(key, ms === undefined ? {} : { ms });
      onUnlocked?.({ keyId: key.keyId, publicKey: key.publicKey, isLocked: () => key.isLocked() });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      passphraseInput.current?.clear();
      setBusy(false);
    }
  };

  const sign = async () => {
    const key = adminKeyHolder.current();
    if (key === null) {
      setError('The admin key is locked: unlock it with the passphrase first.');
      return;
    }
    setError(null);
    try {
      const signed = await signRegistration(registration, key.privateKey);
      // A signature is a use: the idle time restarts. "Ask every time": the key does not outlive this signature.
      if (adminKeyHolder.keepChoice() === 'ask') {
        adminKeyHolder.lock();
      } else {
        adminKeyHolder.touch();
      }
      onSigned?.(signed);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // `signOnlyWithExtension` ON: this component types the passphrase in the page and keeps the key in the page, which that setting forbids. NOT wired to the extension: loud, no field.
  if (viaExtension) {
    return <Notice variant="warning" label="Signing only with the extension is on, but this component unlocks the key with a passphrase typed in the page, which that setting forbids, and it cannot sign with the extension yet (not built). Nothing can be signed here: use the command line (machine admin ...), or turn off signing only with the extension." />;
  }
  return (
    <VerticalStack gap="gap-3">
      {unlocked ? (
        <VerticalStack gap="gap-2">
          <UnlockedKeyBar />
          <LabelledStack direction="block">
            <ButtonAction label="Sign" variant="primary" onClick={sign} />
          </LabelledStack>
        </VerticalStack>
      ) : (
        <LabelledStack
          as="form"
          gap="2"
          onSubmit={e => {
            e.preventDefault();
            void unlock();
          }}
        >
          {/* FieldSecret is uncontrolled: the passphrase lives in its input only, read at submit and cleared at once. */}
          <PassphraseRow passphrase={passphraseInput} hint={hint} busy={busy} />
          <LabelledStack direction="block">
            <ButtonAction type="submit" label="Unlock" variant="primary" loading={busy} disabled={busy} />
          </LabelledStack>
        </LabelledStack>
      )}
      {error !== null && <Notice variant="danger" label={error} />}
    </VerticalStack>
  );
}
