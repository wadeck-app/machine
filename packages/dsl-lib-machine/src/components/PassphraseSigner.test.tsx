import { encryptAdminKey, generateSigningKeyPair, keyId, verifyRegistration, type RegistrationBody } from '@wadeck-app/machine-core';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { PassphraseSigner } from './PassphraseSigner.js';

const PASSPHRASE = 'correct horse battery staple 7391';
const KEY_FILE_URL = '/api/modules/machine/admin-key';

// Every unlock derives 600 000 PBKDF2 iterations: a handful of real ones in this file, not more (the machine is a working desktop).
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));

const NOW = Math.floor(Date.now() / 1000);
const body = (): RegistrationBody => ({
  v: 1,
  uuid: '11111111-1111-4111-8111-111111111111',
  name: 'laptop',
  identityPublicKey: generateSigningKeyPair().publicKey,
  serial: 1,
  validFrom: NOW - 10,
  validTo: NOW + 3600,
  adminKeyId: keyId(admin.publicKey),
});

// The handler the view gives the component (a GET action): answers the text of the file, or rejects with the cause.
let reader: (url: string) => Promise<string> = async () => keyFile;
function stubReader(answer: Response | Error) {
  const read = vi.fn(async (_url: string): Promise<string> => {
    if (answer instanceof Error) {
      throw answer;
    }
    if (!answer.ok) {
      throw new Error(`the server answered ${answer.status}`);
    }
    return answer.clone().text();
  });
  reader = read;
  return read;
}

beforeEach(() => {
  stubReader(new Response(keyFile, { status: 200 }));
});

async function unlock(passphrase = PASSPHRASE) {
  await userEvent.type(screen.getByLabelText('Admin passphrase'), passphrase);
  await userEvent.click(screen.getByRole('button', { name: 'Unlock' }));
}

describe('PassphraseSigner', () => {
  // User report 2026-11-21: the browser autofilled this field like the app-core PIN field (two anonymous password inputs with autocomplete="off",
  // which Chrome ignores for passwords). The field must be distinguishable and say "not a saved login".
  // User rule (same day): the browser must still HELP (save and fill), but under its own login, never mixed with the PIN: the browser keys a
  // saved password by site + username, so the form carries a fixed username (read-only, visually hidden) and a current-password field.
  it('the passphrase is a saved login of its own for the browser: fixed username field, own name and id, current-password, no opt-out', () => {
    const { container } = render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    const field = screen.getByLabelText('Admin passphrase') as HTMLInputElement;
    expect(field).toHaveAttribute('name', 'machine-admin-passphrase');
    expect(field).toHaveAttribute('id', 'machine-admin-passphrase');
    expect(field).toHaveAttribute('autocomplete', 'current-password');
    expect(field.hasAttribute('data-1p-ignore')).toBe(false);
    expect(field.hasAttribute('data-lpignore')).toBe(false);
    const user = container.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    expect(user).not.toBeNull();
    expect(user.value).toBe('machine-admin');
    expect(user.readOnly).toBe(true);
    expect(user.form).toBe(field.form);
    // The name is fixed by FieldSecret (dsl-ui 508).
    expect(user.name).toBe('username');
  });

  it('starts locked: asks for the passphrase and offers no signing', () => {
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    expect(screen.getByLabelText('Admin passphrase')).toHaveAttribute('type', 'password');
    expect(screen.queryByRole('button', { name: 'Sign' })).toBeNull();
  });

  it('unlocks, signs the registration in the page and hands over a signature machine-core verifies', async () => {
    const onSigned = vi.fn();
    const registration = body();
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={registration} onSigned={onSigned} unlockSeconds={300} />);
    await unlock();
    const sign = await screen.findByRole('button', { name: 'Sign' });
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    await userEvent.click(sign);
    await waitFor(() => expect(onSigned).toHaveBeenCalledTimes(1));
    const signed = onSigned.mock.calls[0]![0];
    expect(signed.body).toEqual(registration);
    expect(verifyRegistration(signed, { adminPublicKey: admin.publicKey, now: NOW }).ok).toBe(true);
    expect(document.body.innerHTML).not.toContain(PASSPHRASE);
  }, 120_000);

  it('a wrong passphrase gives the actionable message, keeps the field, and never echoes the passphrase', async () => {
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    await unlock('definitely not the passphrase 123');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('wrong passphrase or damaged key file');
    expect(alert.textContent).not.toContain('definitely not the passphrase 123');
    expect(screen.getByLabelText('Admin passphrase')).toBeInTheDocument();
  }, 120_000);

  it('a key file the backend cannot serve is reported with the status and the address', async () => {
    stubReader(new Response('nope', { status: 404 }));
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    await unlock();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('404');
    expect(alert).toHaveTextContent(KEY_FILE_URL);
  });

  it('a network failure is reported with the cause', async () => {
    stubReader(new Error('connect ECONNREFUSED'));
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    await unlock();
    expect(await screen.findByRole('alert')).toHaveTextContent('ECONNREFUSED');
  });

  it('refuses an empty passphrase without unlocking (the file was read once at mount, for the hint)', async () => {
    const readMock = stubReader(new Response(keyFile, { status: 200 }));
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    await waitFor(() => expect(readMock).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the admin passphrase');
    expect(readMock).toHaveBeenCalledTimes(1);
  });

  it('"Lock now" locks: the signing button goes away and the passphrase is asked again', async () => {
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} unlockSeconds={300} />);
    await unlock();
    await screen.findByRole('button', { name: 'Sign' });
    await userEvent.click(screen.getByRole('button', { name: 'Lock now' }));
    expect(screen.queryByRole('button', { name: 'Sign' })).toBeNull();
    expect(screen.getByLabelText('Admin passphrase')).toBeInTheDocument();
  }, 120_000);

  it('locks itself when the unlock time runs out', async () => {
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} unlockSeconds={1} />);
    await unlock();
    // The unlock must have happened first (the field is on screen while the key is still being derived): then the time runs out.
    await screen.findByRole('button', { name: 'Sign' }, { timeout: 20_000 });
    await waitFor(() => expect(screen.getByLabelText('Admin passphrase')).toBeInTheDocument(), { timeout: 5000 });
    expect(screen.queryByRole('button', { name: 'Sign' })).toBeNull();
  }, 120_000);

  it('does NOT lock on unmount (decision 92): the key survives a navigation inside the SPA, and the next mount signs without asking the passphrase again', async () => {
    const onUnlocked = vi.fn();
    const onSigned = vi.fn();
    const first = render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} onUnlocked={onUnlocked} unlockSeconds={300} />);
    await unlock();
    await screen.findByRole('button', { name: 'Sign' });
    const { isLocked } = onUnlocked.mock.calls[0]![0] as { isLocked: () => boolean };
    expect(isLocked()).toBe(false);
    first.unmount();
    expect(isLocked()).toBe(false);
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} onSigned={onSigned} />);
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    expect(screen.getByText(/Admin key unlocked, locks in/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign' }));
    await waitFor(() => expect(onSigned).toHaveBeenCalledTimes(1));
  }, 120_000);

  it('"Ask every time" (and no explicit duration): the key is locked again right after the signature', async () => {
    adminKeyHolder.setKeep('ask');
    const onSigned = vi.fn();
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} onSigned={onSigned} />);
    await unlock();
    await userEvent.click(await screen.findByRole('button', { name: 'Sign' }));
    await waitFor(() => expect(onSigned).toHaveBeenCalledTimes(1));
    expect(adminKeyHolder.current()).toBeNull();
    expect(screen.getByLabelText('Admin passphrase')).toBeInTheDocument();
  }, 120_000);

  it('rejects a body machine-webcrypto refuses, naming the field, and calls nothing', async () => {
    const onSigned = vi.fn();
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={{ ...body(), name: '!!' }} onSigned={onSigned} unlockSeconds={300} />);
    await unlock();
    await userEvent.click(await screen.findByRole('button', { name: 'Sign' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('registration: name');
    expect(onSigned).not.toHaveBeenCalled();
  }, 120_000);
});

describe('PassphraseSigner passphrase hint (decision 57)', () => {
  const hinted = JSON.stringify(encryptAdminKey(admin, PASSPHRASE, { hint: 'the street of my first school' }));

  it('shows the hint of the key file before anything is typed', async () => {
    stubReader(new Response(hinted, { status: 200 }));
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    const field = await screen.findByLabelText('Admin passphrase');
    await waitFor(() => expect(document.getElementById(field.getAttribute('aria-describedby') ?? 'none')).toHaveTextContent('Hint: the street of my first school'));
    expect(screen.queryByTestId('passphrase-hint')).toBeNull();
    expect(field).toHaveValue('');
  });

  it('shows nothing when the key has no hint', async () => {
    const readMock = stubReader(new Response(keyFile, { status: 200 }));
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    await waitFor(() => expect(readMock).toHaveBeenCalled());
    expect(screen.queryByTestId('passphrase-hint')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a malformed hint is refused with the message of the key file reader', async () => {
    stubReader(new Response(JSON.stringify({ ...JSON.parse(hinted), hint: 'x'.repeat(81) }), { status: 200 }));
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/the hint is malformed.*restore the file from another machine/);
    expect(screen.queryByTestId('passphrase-hint')).toBeNull();
  });

  it('a key file that cannot be read is reported at once with the fix, not at the unlock', async () => {
    stubReader(new Response('nope', { status: 500 }));
    render(<PassphraseSigner readKeyFile={(url) => reader(url)} keyFileUrl={KEY_FILE_URL} registration={body()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Cannot read the admin key file.*500/);
  });
});
