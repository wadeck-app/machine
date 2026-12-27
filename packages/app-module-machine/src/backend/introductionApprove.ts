import { printableAscii } from '@wadeck-app/machine-core';
import { ageText, isCandidacyId, review, type CandidacyListView } from './candidacies.js';
import { APPROVE_STATUS, IMPORT_FIELDS, IMPORT_TIMEOUT_MS, isObject, parseBody, type ApproveDeps, type RouteContext } from './candidacyApprove.js';
import { callDaemon } from './daemonClient.js';
import { errorBody, type ErrorBody } from './errorBody.js';
import { checkModuleHeader } from './guard.js';

// Approve or reject from the page the machine that joined through the acceptance window of THIS machine (relay-free.md section 3.1 steps 5 and 6, section 10). The window and the
// waiting session live in the daemon; these routes carry the daemon commands `introductionCandidacies`, `importCandidate` and `introductionDecide`. The browser signs the registrations
// and seals the approval (the same flow as the relay candidacy: candidacyApprove.ts); nothing here signs or sees a passphrase or a pair secret in clear. Approving widens rights (hard
// rule 4): the daemon verifies the registration against the pinned admin key before it trusts the candidate, and this route refuses a registration that is not about the machine the
// window lists NOW (uuid, random, key and name), so a stale page or a swapped key cannot get another machine enrolled. `sensitive` (the app-core PIN) plus the module header.

/** The HTTP status of a refusal of the daemon commands `introductionCandidacies` and `introductionDecide` (anything not listed is 502; the answer carries the daemon's own sentence). */
const INTRODUCTION_DECIDE_STATUS: Record<string, number> = {
  'no-daemon': 409,
  'no-window': 409,
  unknown: 404,
  'not-connected': 409,
  'too-large': 400,
  'already-decided': 409,
  'bad-request': 400,
};

const NOT_LISTED = 'the acceptance window of this machine does not list this machine (it left, the window closed or ran out, or the daemon restarted): nothing was imported or approved. Open a new window ("Add a machine") and ask the new machine to run `machine join --via <address>` again';

/** What the page needs to compute the security code and sign: a row of the Candidacies list, for a machine of the window. */
export interface IntroductionCandidateRow {
  id: string;
  name: string;
  hostname: string;
  observedIp: string;
  uuid: string | undefined;
  identityPublicKey: string | undefined;
  random: string | undefined;
  /** The candidacy code the module recomputed (the page recomputes it too and refuses a difference). */
  code: string | undefined;
  rebind: false;
  policyMode: 'admin' | 'local' | undefined;
  ageText: string;
  expiresAt: number | undefined;
  problems: string[];
  canApprove: boolean;
  source: 'introduction';
}

// The words of the module are about a relay candidacy (`--resume`, "the relay"); the machine of the window is not one: it asks again with a new window.
const aboutTheNewMachine = (text: string): string =>
  text
    .replace(/posted by an older `machine join`, or the relay dropped it/g, 'sent by an older `machine join`: run `machine cli update` on the new machine')
    .replace(/the relay is inconsistent or swapped the key/g, 'the key was swapped on the way')
    .replace(/`machine join --resume`/g, '`machine join --via <address>` (after "Add a machine" opened a new window)')
    .replace(/the relay/g, 'the new machine');

function rowOf(view: CandidacyListView, now: number): IntroductionCandidateRow {
  const problems = view.problems.map(aboutTheNewMachine);
  const open = view.expiresAt === undefined || view.expiresAt > now;
  return {
    id: view.id,
    name: view.name,
    hostname: view.hostname,
    observedIp: view.observedIp,
    uuid: view.uuid,
    identityPublicKey: view.identityPublicKey,
    random: view.random,
    code: view.code,
    rebind: false,
    policyMode: view.policyMode,
    ageText: ageText(view.ageSeconds),
    expiresAt: view.expiresAt,
    problems,
    canApprove: open && problems.length === 0 && view.uuid !== undefined && view.identityPublicKey !== undefined && view.random !== undefined && view.code !== undefined,
    source: 'introduction',
  };
}

export function registerIntroductionApproveRoutes(ctx: RouteContext, deps: ApproveDeps): void {
  const SENSITIVE = { effect: 'sensitive' } as const;

  /** One daemon command: its answer, or the failure to send (a refusal keeps the daemon's reason and sentence). */
  const daemon = async (command: string, payload: unknown, statuses: Record<string, number>, timeoutMs?: number): Promise<{ ok: true; answer: Record<string, unknown> } | { ok: false; failure: ErrorBody }> => {
    const answer = (await callDaemon(deps.configDir(), command, timeoutMs, payload)) as unknown;
    if (isObject(answer) && answer['ok'] === false) {
      const reason = typeof answer['reason'] === 'string' ? answer['reason'] : 'refused';
      const status = statuses[reason] ?? 502;
      return { ok: false, failure: errorBody(status, reason, typeof answer['message'] === 'string' ? answer['message'] : `the daemon refused the ${command} command`) };
    }
    return { ok: true, answer: isObject(answer) ? answer : {} };
  };

  /** The candidates of the window, reviewed. */
  const listed = async (now: number): Promise<{ ok: true; views: CandidacyListView[] } | { ok: false; failure: ErrorBody }> => {
    const out = await daemon('introductionCandidacies', undefined, INTRODUCTION_DECIDE_STATUS);
    if (!out.ok) {
      return out;
    }
    const list = out.answer['candidacies'];
    if (!Array.isArray(list)) {
      return { ok: false, failure: errorBody(502, 'daemon_error', 'the daemon answered the list of the acceptance window without a "candidacies" list: it is not the same version as this module, update it with `machine cli update` and restart it') };
    }
    return { ok: true, views: list.map((entry) => review(entry, now)) };
  };

  // Plain read, like GET /introduction: public values only (the key and random the machine sent, never the PIN or a secret).
  ctx.registerRoute('GET', '/introduction/candidates', async (_req, reply) => {
    try {
      const now = Math.floor(Date.now() / 1000);
      const out = await listed(now);
      if (!out.ok) {
        return reply.code(out.failure.status).send(out.failure);
      }
      const candidates = out.views.map((v) => rowOf(v, now));
      return reply.code(200).send({ candidates, count: candidates.length });
    } catch (err) {
      const failure = deps.failureOf(err);
      return reply.code(failure.status).send(failure);
    }
  });

  ctx.registerRoute('POST', '/introduction/candidates/:id/approve', async (req, reply) => {
    const refusal = checkModuleHeader(req);
    if (refusal !== undefined) {
      return reply.code(refusal.status).send(errorBody(refusal.status, 'module_header', refusal.error));
    }
    const id = isObject(req) && isObject(req['params']) ? req['params']['id'] : undefined;
    if (typeof id !== 'string' || !isCandidacyId(id)) {
      return reply.code(400).send(errorBody(400, 'bad_request', 'the id must be the id of the machine of the acceptance window (1 to 128 letters, digits, "-" or "_"): reload the page and approve the machine again'));
    }
    const parsed = parseBody(isObject(req) ? req['body'] : undefined);
    if (typeof parsed === 'string') {
      return reply.code(400).send(errorBody(400, 'bad_request', parsed));
    }
    const { approval, adminImport } = parsed;
    // The machine of the window is never this machine, and an approval of a machine this one does not trust yet is valid only with the registration the admin key signed for it.
    if (adminImport === null) {
      return reply.code(400).send(errorBody(400, 'bad_request', 'an approval of a machine of the acceptance window carries the import of its registration (signed by the admin key), "adminImport" is null here: reload the page and approve again'));
    }

    let imported = false;
    try {
      // The page may be stale: the window is read AGAIN, and everything below is checked against what it lists now.
      const out = await listed(Math.floor(Date.now() / 1000));
      if (!out.ok) {
        return reply.code(out.failure.status).send(out.failure);
      }
      const view = out.views.find((v) => v.id === id);
      if (view === undefined) {
        return reply.code(404).send(errorBody(404, 'not_found', NOT_LISTED));
      }
      if (view.problems.length > 0 || view.uuid === undefined || view.identityPublicKey === undefined || view.random === undefined) {
        return reply.code(409).send(errorBody(409, 'cannot_approve', `this machine cannot be approved: ${view.problems.map(aboutTheNewMachine).join('; ') || 'its candidacy is incomplete'}. Nothing was imported or approved; Reject it and run \`machine join --via <address>\` on the new machine again`));
      }
      if (approval.random !== view.random) {
        return reply.code(409).send(errorBody(409, 'random_mismatch', 'the approval answers another candidacy than the one the window lists now (its random differs): nothing was imported or approved. Reload the page and approve again'));
      }
      const fields = Object.fromEntries(IMPORT_FIELDS.map((k) => [k, adminImport[k]]));
      const registration = isObject(fields['registration']) && isObject(fields['registration']['body']) ? fields['registration']['body'] : undefined;
      if (fields['candidateUuid'] !== view.uuid || fields['random'] !== view.random || registration === undefined || registration['uuid'] !== view.uuid || registration['identityPublicKey'] !== view.identityPublicKey || registration['name'] !== view.name) {
        return reply.code(409).send(errorBody(409, 'import_mismatch', 'the import for this machine is not about the machine the window lists now (uuid, random, key or name differ): nothing was imported or approved. Reload the page and approve again'));
      }
      // Only these fields go to the daemon, re-built here; it verifies the registration against the pinned admin key.
      const imp = await daemon('importCandidate', fields, APPROVE_STATUS, IMPORT_TIMEOUT_MS);
      if (!imp.ok) {
        return reply.code(imp.failure.status).send(imp.failure);
      }
      imported = true;
      const candidate = imp.answer['candidate'];
      const importedAs = isObject(candidate) && typeof candidate['uuid'] === 'string' && typeof candidate['name'] === 'string' ? { uuid: candidate['uuid'], name: candidate['name'] } : undefined;
      // Trust the candidate here BEFORE telling it: when the decision fails the extra entry is harmless, the opposite order could leave an enrolled machine this one does not know.
      const decided = await daemon('introductionDecide', { id, approval }, INTRODUCTION_DECIDE_STATUS);
      if (!decided.ok) {
        const f = decided.failure;
        return reply.code(f.status).send(errorBody(f.status, f.kind, `${f.error}. The candidate was NOT approved${imported ? '; its registration was already added to the peers of this machine (harmless, the candidate cannot use it before it is enrolled)' : ''}. Reload the page to see the state of the window and whether the machine is still waiting`));
      }
      return reply.code(200).send({ ok: true, id, message: `${printableAscii(view.name)} approved: it finishes on the new machine once the security codes are compared`, ...(importedAs === undefined ? {} : { imported: importedAs }) });
    } catch (err) {
      const failure = deps.failureOf(err);
      return reply.code(failure.status).send(failure);
    }
  }, SENSITIVE);

  // A rejection only restricts (hard rule 4): no signature, no passphrase. The id is the path and the decision is fixed here, so this route can never approve. Sensitive (the app-core PIN): it makes this machine answer a stranger and closes the window.
  ctx.registerRoute('POST', '/introduction/candidates/:id/reject', async (req, reply) => {
    const refusal = checkModuleHeader(req);
    if (refusal !== undefined) {
      return reply.code(refusal.status).send(errorBody(refusal.status, 'module_header', refusal.error));
    }
    const id = isObject(req) && isObject(req['params']) ? req['params']['id'] : undefined;
    if (typeof id !== 'string' || !isCandidacyId(id)) {
      return reply.code(400).send(errorBody(400, 'bad_request', 'the id must be the id of the machine of the acceptance window (1 to 128 letters, digits, "-" or "_"): reload the page and reject the machine again'));
    }
    try {
      const out = await daemon('introductionDecide', { id, reject: true }, INTRODUCTION_DECIDE_STATUS);
      if (!out.ok) {
        return reply.code(out.failure.status).send(out.failure);
      }
      // The page sends the name of the machine: it only words the message, it decides nothing.
      const sent = isObject(req) && isObject(req['body']) ? req['body']['name'] : undefined;
      const who = typeof sent === 'string' && sent.length > 0 && sent.length <= 64 ? printableAscii(sent) : 'The machine';
      return reply.code(200).send({ ok: true, id, message: `${who} rejected: the candidate is told now, and the window is closed` });
    } catch (err) {
      const failure = deps.failureOf(err);
      return reply.code(failure.status).send(failure);
    }
  }, SENSITIVE);
}
