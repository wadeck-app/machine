import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';
import { signerPairLocalScenario } from './signerPairLocalScenario.js';
import { activitySeveralSeed } from './activitySeveralSeed.js';
import { candidaciesRoutes } from './candidaciesMock.js';
import { introductionRoutes, type IntroductionSeedName } from './candidaciesIntroductionMock.js';
import type { CandidaciesState } from './candidaciesState.js';
import { machinesRoutes } from './machinesMock.js';
import { networksRoutes, type NetworksSeedName } from './networksMock.js';
import { allowedRoutes } from './machinesAllowedMock.js';
import { requestsRoutes } from './machinesRequestsMock.js';
import { extensionInstallRoutes } from './extensionRefreshMock.js';
import { allowedSeed, requestsSeed, type AllowedSeedName, type RequestsSeedName } from './machinesRequestsSeeds.js';
import { requestsLongSeed } from './machinesRequestsLongSeed.js';
import { requestsHistorySeed } from './machinesRequestsHistorySeed.js';
import { requestsNoticesSeed } from './machinesRequestsNoticesSeed.js';
import { requestsSetsSeed, type RequestsSetsSeedName } from './machinesRequestsSetsSeed.js';
import { machinesSeed, type MachinesSeedName } from './machinesSeeds.js';
import approvalCodesRecallable from './scenarioSeeds/approval-codes-recallable.json';
import approveResultDelivered from './scenarioSeeds/approve-result-delivered.json';
import approveResultFailed from './scenarioSeeds/approve-result-failed.json';
import approveResultRefused from './scenarioSeeds/approve-result-refused.json';
import approveResultPartial from './scenarioSeeds/approve-result-partial.json';
import approveResultOffline from './scenarioSeeds/approve-result-offline.json';
import approveResultWithAliases from './scenarioSeeds/approve-result-with-aliases.json';
import candidateAllowListAdmin from './scenarioSeeds/candidate-allow-list-admin.json';
import candidateAllowListLocal from './scenarioSeeds/candidate-allow-list-local.json';
import candidateAllowListUndeclared from './scenarioSeeds/candidate-allow-list-undeclared.json';
import candidateExpired from './scenarioSeeds/candidate-expired.json';
import empty from './scenarioSeeds/empty.json';
import onePending from './scenarioSeeds/one-pending.json';
import pendingRevokedEarlier from './scenarioSeeds/pending-revoked-earlier.json';
import pendingWithProblems from './scenarioSeeds/pending-with-problems.json';
import internalError500 from './scenarioSeeds/internal-error-500.json';
import relayError503 from './scenarioSeeds/relay-error-503.json';
import relayUnreachable502 from './scenarioSeeds/relay-unreachable-502.json';
import severalPending from './scenarioSeeds/several-pending.json';

// The scenarios of the module (dev-only mocks of a page, see "Scenarios" of module-authoring.md): the Candidacies page (`/candidacies`) and the Machines page (`/`).
// Plain objects (structurally the `ScenarioDefinition` of the SDK): src/dsl-scenarios/index.ts hands them to `defineScenarios`. They live in src/commons because the
// module check forbids src/backend (where their tests are) to import src/dsl-scenarios. BROWSER code: no Node API, no package. The data is fake
// (src/commons/scenarioSeeds, machinesSeeds.ts); the logic is the pure state machines of src/commons, so that Approve / Reject / Revoke change what the next request
// returns. Pick one in the A/B dock of the dev server or with `?scenario=<id>`, see .claude/specs/2026-11-13_machine-network/scenarios.md.

/** One scenario of the dock. */
export interface ScenarioDef {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly pages: readonly string[];
  readonly create: () => { readonly routes: MockRoutes };
}

/**
 * The passphrase of the admin key of the scenarios. It is a FIXTURE, not a secret: the key (an obviously fake one, see seedBuilders.testUtil.ts) exists only for the
 * scenarios and is trusted by no machine. It is published here, in the hints and nowhere else (the hint of the key file cannot hold it: machine-core refuses a hint
 * that contains the passphrase).
 */
export const SCENARIO_PASSPHRASE = 'scenario-passphrase-2026';

// What every scenario where something can be signed says: the signature is real (a throwaway key, signed registrations), so the flow goes up to the result view.
const SIGN = `Scenario key: passphrase ${SCENARIO_PASSPHRASE}, trusted by nothing. Type it in the passphrase field to reach the result view; any other passphrase shows the "wrong passphrase" message.`;

interface CandidaciesScenario {
  id: string;
  label: string;
  hint: string;
  seed: CandidaciesState;
  /** Delay of the approve and distribute routes (a slow scenario); default: the small write delay. */
  writeDelayMs?: number;
}

const candidacies: CandidaciesScenario[] = [
  { id: 'empty', label: 'No candidacy', hint: 'Look at the empty table and the timeline with every step still to do.', seed: empty as CandidaciesState },
  { id: 'one-pending', label: 'One candidacy pending', hint: `A first enrollment (mac-m2, 4 minutes old): open the row, then Reject it (the row goes) or press Approve. ${SIGN}`, seed: onePending as CandidaciesState },
  {
    id: 'several-pending',
    label: 'Several candidacies pending',
    hint: `Two rows, the timeline follows the oldest; thinkcentre reuses a uuid bound to a revoked token (warning in the approval panel under the table). ${SIGN}`,
    seed: severalPending as CandidaciesState,
  },
  {
    id: 'pending-revoked-earlier',
    label: 'Candidate revoked earlier',
    hint: `mac-m2 was revoked at serial 3: the approval panel warns REVOKED and prints no code to compare. ${SIGN}`,
    seed: pendingRevokedEarlier as CandidaciesState,
  },
  {
    id: 'pending-with-problems',
    label: 'Candidacy with problems',
    hint: 'No uuid in the candidacy: the status text names the problem, Approve is not offered, Reject still works.',
    seed: pendingWithProblems as CandidaciesState,
  },
  {
    id: 'relay-error-503',
    label: 'No admin relay token (to configure)',
    hint: 'Not an error: a to-configure state with the button "Log in to the relay". Press it: the code appears, the mock admin confirms in the relay console after 8 seconds, then the list loads. No PIN in a scenario.',
    seed: relayError503 as CandidaciesState,
  },
  { id: 'relay-unreachable-502', label: 'Relay unreachable (502)', hint: 'The relay does not answer: the cause and a Retry button (it asks the sources again and the failure stays: the scenario never recovers).', seed: relayUnreachable502 as CandidaciesState },
  { id: 'internal-error-500', label: 'Internal error (500)', hint: 'A bug of the module: the page says it is an internal error and offers Retry and Copy details (cause, route, status), no command.', seed: internalError500 as CandidaciesState },
  {
    id: 'approve-result-delivered',
    label: 'Approval: documents delivered',
    hint: `Planned delivery: thinkcentre and mac-m2 take the documents directly. ${SIGN}`,
    seed: approveResultDelivered as CandidaciesState,
  },
  {
    id: 'approve-result-partial',
    label: 'Approval: delivery partial',
    hint: `Planned delivery: mac-m2 delivered, thinkcentre waits in the relay inbox. ${SIGN}`,
    seed: approveResultPartial as CandidaciesState,
  },
  {
    id: 'approve-result-offline',
    label: 'Approval: a machine is offline (no relay)',
    hint: `No relay is configured. Planned delivery: mac-m2 takes the documents directly, thinkcentre cannot be reached: its line says it is offline, signed and recorded here, not delivered yet, with the exact fix (a warning, not a failure). Press "Retry delivery": the kept documents go straight to thinkcentre, as when it comes back online. ${SIGN}`,
    seed: approveResultOffline as CandidaciesState,
  },
  {
    id: 'approve-result-failed',
    label: 'Approval: delivery failed',
    hint: `Planned delivery: the relay refuses the documents, both machines failed and the retry command is shown. ${SIGN}`,
    seed: approveResultFailed as CandidaciesState,
  },
  {
    id: 'approve-result-refused',
    label: 'Approval: a machine runs an older build',
    hint: `Planned delivery: mac-m2 takes the documents directly, thinkcentre refuses them because its build is older (the cause is on its line). Press "Retry delivery" in the result: the same documents go straight to it, as after "machine cli update" there. ${SIGN}`,
    seed: approveResultRefused as CandidaciesState,
  },
  {
    id: 'approve-result-with-aliases',
    label: 'Approval: network aliases held',
    hint: `The admin machine holds a signed list of network aliases: the approval also seals it, as it is, to mac-m2 (the machine approved), and the machines list is the same as for the delivered result. ${SIGN}`,
    seed: approveResultWithAliases as CandidaciesState,
  },
  {
    id: 'approve-slow-sign',
    label: 'Approval: slow signature and delivery',
    hint: `As the delivered result, but the approval and the delivery answer after 10 seconds each: look at the "Signing" and "Sending the documents" lines of the approval panel under the table. ${SIGN}`,
    seed: approveResultDelivered as CandidaciesState,
    writeDelayMs: 10_000,
  },
  {
    id: 'approval-codes-recallable',
    label: 'Security codes kept',
    hint: 'mac-m2 was approved 4 minutes ago: look at its code on the last step of the timeline, and the older reminder below (2 days).',
    seed: approvalCodesRecallable as CandidaciesState,
  },
  { id: 'candidate-expired', label: 'Candidacy expired', hint: 'Posted 20 minutes ago, expired for 5: the row says why it cannot be decided (no Approve, no Reject).', seed: candidateExpired as CandidaciesState },
  {
    id: 'candidate-allow-list-admin',
    label: 'Candidate chose: admin allow list',
    hint: `mac-m2 declared that the admin manages its allow list: open the row ("allow list: admin"), press Approve: no warning in the panel. ${SIGN}`,
    seed: candidateAllowListAdmin as CandidaciesState,
  },
  {
    id: 'candidate-allow-list-local',
    label: 'Candidate chose: its own allow list',
    hint: `mac-m2 declared that it manages its own allow list: open the row ("allow list: local"), press Approve: the panel warns, before the passphrase, that the policies signed here will be refused there. ${SIGN}`,
    seed: candidateAllowListLocal as CandidaciesState,
  },
  {
    id: 'candidate-allow-list-undeclared',
    label: 'Candidate did not say (older build or relay)',
    hint: `mac-m2 posted a candidacy without the allow list type: the row says "allow list: not declared", the approval panel adds no warning. ${SIGN}`,
    seed: candidateAllowListUndeclared as CandidaciesState,
  },
];

interface IntroductionScenario {
  id: IntroductionSeedName;
  label: string;
  hint: string;
}

// "Add a machine" (decision 179): the acceptance window of this machine, on the Candidacies page, above an empty table of relay candidacies. Opening the window asks no passphrase (it grants
// no right; the app-core PIN of a dev scenario is not asked); approving the machine that joined does (the throwaway key of the scenarios). The PIN of a scenario is always 0427.
const introductions: IntroductionScenario[] = [
  {
    id: 'introduction-open',
    label: 'Add a machine: open a window',
    hint: 'Press "Open acceptance window": the PIN (0427) shows once with the time left and the command to type on the new machine, per address. Close window removes the PIN; it expires by itself after 15 minutes. Reload the page: the window is read again, with no PIN.',
  },
  {
    id: 'introduction-candidate-waiting',
    label: 'Add a machine: a machine joins',
    hint: `Press "Open acceptance window": 8 seconds later mac-m2 dials in with the right PIN and its card appears under the PIN with Approve and Reject. Approve: the passphrase of the scenario key signs, the window closes at this decision and the result shows the security code (the new machine shows the same one) and the documents delivered. Reject: a confirmation, then the window closes. ${SIGN}`,
  },
  {
    id: 'introduction-open-after-reload',
    label: 'Add a machine: window open after a reload',
    hint: `A window opened earlier is still open (10 minutes left) and mac-m2 is connected: no PIN is shown again, Approve and Reject are offered at once. "Open a new window" closes it and opens another one, with a new PIN. ${SIGN}`,
  },
  {
    id: 'introduction-approve-delivered',
    label: 'Add a machine: approved, documents delivered',
    hint: `mac-m2 is waiting in the open window. Press Approve and type the passphrase: the window closes at the decision, the result names the security code and says thinkcentre and mac-m2 have their documents ("handed over" on its introduction connection for mac-m2). After "Close" the card says mac-m2 was approved. ${SIGN}`,
  },
  {
    id: 'introduction-approve-delivery-failed',
    label: 'Add a machine: approved, delivery to it failed',
    hint: `mac-m2 is waiting. Approve it: the approval stands but its connection ended before the documents were handed over (a failed line with its cause and the exact command). "Retry delivery" delivers them, as when the machine has confirmed its code and is reachable. ${SIGN}`,
  },
  {
    id: 'introduction-approve-not-connected',
    label: 'Add a machine: its connection ended before the decision',
    hint: `mac-m2 is waiting. The first Approve is refused: its connection ended, it was NOT approved (the panel says so, with the command to run on the new machine). The card shows it as not connected; 8 seconds later it dials in again and Approve works. ${SIGN}`,
  },
  {
    id: 'introduction-failure-cap',
    label: 'Add a machine: closed after 3 wrong PINs',
    hint: 'The window closed after 3 wrong PINs: the page says so and what to do. "Open a new window" starts a fresh one.',
  },
  {
    id: 'introduction-expired',
    label: 'Add a machine: window expired',
    hint: 'The window ran out of time (15 minutes): the page says so, "Open a new window" starts a fresh one.',
  },
];

interface MachinesScenario {
  id: MachinesSeedName;
  label: string;
  hint: string;
}

const machines: MachinesScenario[] = [
  { id: 'only-this-machine', label: 'Only this machine', hint: 'A single row (this machine): Rename and Aliases, no Revoke button; nobody else is trusted yet, so a rename of this machine tells nobody.' },
  {
    id: 'two-trusted-peers',
    label: 'Two trusted peers',
    hint: `thinkcentre is reachable directly, mac-m2 is not (notice and reachability columns); Revoke opens the dialog. ${SIGN}`,
  },
  {
    id: 'peer-revoked-earlier',
    label: 'A peer was revoked earlier',
    hint: `mac-m2 (revoked, serial 3) is gone from the list; only thinkcentre can be revoked, and nobody else is left to tell. ${SIGN}`,
  },
  {
    id: 'revoke-delivered',
    label: 'Revoke: documents delivered',
    hint: `Planned delivery after a Revoke of mac-m2: thinkcentre takes the documents directly (success notice). ${SIGN}`,
  },
  {
    id: 'revoke-partial',
    label: 'Revoke: delivery partial',
    hint: `Planned delivery after a Revoke of mac-m2: thinkcentre is offline, its document waits in the relay inbox (warning). ${SIGN}`,
  },
  {
    id: 'revoke-offline',
    label: 'Revoke: a peer is offline (no relay)',
    hint: `No relay is configured. Revoke thinkcentre: the revocation is signed and recorded here, mac-m2 cannot be reached so it does not have it yet (Offline badge, a warning, not a failure). Press "Retry delivery": the kept document goes straight to mac-m2, as when it comes back online. ${SIGN}`,
  },
  {
    id: 'revoke-failed',
    label: 'Revoke: delivery failed',
    hint: `Planned delivery after a Revoke of mac-m2: the relay refuses the document; the revocation stands and the retry command is shown. ${SIGN}`,
  },
  {
    id: 'relay-unreachable',
    label: 'Revoke: relay unreachable',
    hint: `Planned delivery after a Revoke of mac-m2: the relay is down, nobody is told and mac-m2 is not removed from the relay (both listed as failed). ${SIGN}`,
  },
  {
    id: 'rename-delivered',
    label: 'Rename: documents delivered',
    hint: `Rename mac-m2 (row action): thinkcentre and the renamed machine take the documents directly. Try a refused name first: thinkcentre (taken), think-centre (lookalike), work (network alias of thinkcentre; tc is its own alias, accepted). ${SIGN}`,
  },
  {
    id: 'rename-partial',
    label: 'Rename: delivery partial',
    hint: `Rename mac-m2: thinkcentre takes the documents, the renamed machine does not (failed): the headline, the line per machine and Retry delivery, which delivers it to the relay inbox. ${SIGN}`,
  },
  {
    id: 'rename-offline',
    label: 'Rename: the renamed machine is offline (no relay)',
    hint: `No relay is configured. Rename mac-m2: thinkcentre takes the documents directly, the renamed machine cannot be reached (Offline badge, a warning, not a failure: the rename stands here). Press "Retry delivery": the kept documents go straight to it. ${SIGN}`,
  },
  {
    id: 'rename-failed',
    label: 'Rename: delivery failed',
    hint: `Rename mac-m2: the relay refuses every document; the rename stands, both machines are listed as failed with the terminal command folded; Retry delivery sends them. ${SIGN}`,
  },
  {
    id: 'rename-self-delivered',
    label: 'Rename this machine: delivered',
    hint: `Rename midgard2 (this machine, the first row): the dialog says its new registration has no expiry and replaces the one every peer holds; thinkcentre and mac-m2 take the document directly. Try a refused name first: thinkcentre (taken), think-centre (lookalike), work (network alias of thinkcentre). ${SIGN}`,
  },
  {
    id: 'alias-set',
    label: 'Aliases: set',
    hint: `Aliases (row action): the network list holds tc for mac-m2 and work for thinkcentre, (the Machines table shows them plain). Open Aliases on thinkcentre and add an alias (try My Box!), delivered directly. ${SIGN}`,
  },
  {
    id: 'alias-remove',
    label: 'Aliases: remove',
    hint: `Aliases: open Aliases on the machine that has box or work and press Remove; the removal dialog holds its own passphrase and its own result. ${SIGN}`,
  },
  {
    id: 'alias-conflict',
    label: 'Aliases: refusals and a taken alias',
    hint: `Aliases: the network list holds tc for mac-m2 and work for thinkcentre. Open Aliases on thinkcentre and type thinkcentre (refused: a machine name), think-centre (refused: a lookalike), then tc (refused: it already points to mac-m2, remove it first). ${SIGN}`,
  },
  {
    id: 'alias-partial',
    label: 'Aliases: delivery partial',
    hint: `Aliases: add an alias; thinkcentre takes the list, mac-m2 does not (failed): Retry delivery delivers it to the relay inbox. ${SIGN}`,
  },
  {
    id: 'alias-offline',
    label: 'Aliases: a machine is offline (no relay)',
    hint: `No relay is configured. Add an alias: thinkcentre takes the list, mac-m2 cannot be reached (Offline badge, a warning): "Retry delivery" sends it straight to mac-m2. ${SIGN}`,
  },
  {
    id: 'self-allow-list-local',
    label: 'This machine manages its own allow list',
    hint: `The Allow list column says local for this machine (midgard2) and not reported for the peers (no machine publishes its allow list type yet): open a row for the whole sentence. ${SIGN}`,
  },
  {
    id: 'notices-set',
    label: 'Notices: choose the recipients',
    hint: `Request notices go to midgard2 and thinkcentre. In the Request notices panel press Edit, tick mac-m2, Save, then unlock with the scenario key: both peers take the list directly. ${SIGN}`,
  },
  {
    id: 'notices-partial',
    label: 'Notices: delivery partial',
    hint: `Request notices go to midgard2 and thinkcentre. Edit, change the choice, Save: thinkcentre takes the list, mac-m2 does not (failed) and Retry delivery sends it to the relay inbox. ${SIGN}`,
  },
  {
    id: 'notices-offline',
    label: 'Notices: a machine is offline (no relay)',
    hint: `No relay is configured. Request notices go to midgard2 and thinkcentre. Edit, change the choice, Save: thinkcentre takes the list, mac-m2 cannot be reached (Offline badge, a warning): "Retry delivery" sends it straight to mac-m2. ${SIGN}`,
  },
  {
    id: 'notices-failed',
    label: 'Notices: delivery failed',
    hint: `Request notices go to midgard2 and thinkcentre. Edit, change the choice, Save: the relay refuses every document; the list stands here, both machines are listed as failed with the terminal command. ${SIGN}`,
  },
  {
    id: 'notices-none',
    label: 'Notices: no list signed yet',
    hint: `No list of request-notice recipients was ever signed: nobody receives notices and the page says what to run. Edit, tick at least one machine, Save. ${SIGN}`,
  },
  {
    id: 'notices-only-this-machine',
    label: 'Notices: only this machine',
    hint: `A single machine (midgard2): it is the only one that can receive notices, and nobody else is told when the list changes. ${SIGN}`,
  },
];

interface AllowedScenario {
  id: AllowedSeedName;
  label: string;
  hint: string;
}

// The Allowed page (`/allowed`, MACH-174 D3): thinkcentre lists the policy held here (version 4: "hostname", "uptime"); Delete or Change lifetime reads the machine first.
const allowed: AllowedScenario[] = [
  {
    id: 'allowed-read-fresh',
    label: 'Allowed: delete or change a lifetime, the machine is read first',
    hint: `Open the thinkcentre tab, delete "uptime" (or change its lifetime): the key signs a read of thinkcentre first, the edit is rebuilt on the policy read (version 4), then signed. Nothing else leaves the page. ${SIGN}`,
  },
  {
    id: 'allowed-read-unreachable',
    label: 'Allowed: the machine cannot be read',
    hint: `Delete "uptime" on the thinkcentre tab: thinkcentre cannot be read, nothing is signed, the dialog says why and offers "Sign on the last verified copy without reading thinkcentre" (the copy listed here is version 4) next to "Read again and sign". ${SIGN}`,
  },
  {
    id: 'allowed-read-old-build',
    label: 'Allowed: the machine runs an old build',
    hint: `Delete "uptime" on the thinkcentre tab: thinkcentre does not know the policy-read message, nothing is signed, the dialog says to update it and offers the explicit choice to sign on the copy listed here. ${SIGN}`,
  },
];

interface RequestsScenario {
  id: RequestsSeedName;
  label: string;
  hint: string;
}

// The Requests page (`/requests`): midgard2 is the admin machine and holds requests of its own; thinkcentre and mac-m2 hold others. The key starts LOCKED: the page shows the
// requests of this machine and, with no unlock line, those of the other machines at once (the unsigned requests-peek: they list midgard2 as a notice recipient); the passphrase of the scenario key only matters to sign an Allow.
const requests: RequestsScenario[] = [
  {
    id: 'requests-two-peers',
    label: 'Requests: two peers',
    hint: `Starts locked and needs no unlock: the requests of thinkcentre and mac-m2 are listed with this machine's at once, every 15 s, no unlock line. Deny works on every row; Allow asks the passphrase only if locked (lifetime on the row). ${SIGN}`,
  },
  {
    id: 'requests-peer-unreachable',
    label: 'Requests: a peer unreachable',
    hint: `mac-m2 cannot be reached: one line "mac-m2 is unreachable: its requests are not shown." with Retry, the addresses and the fix in its Details; thinkcentre and this machine are still listed (no unlock needed). No relay is configured: an Allow addressed to mac-m2 (Allowed page, a batch) is signed and recorded here and answers OFFLINE (a warning that names mac-m2 and the "machine admin resend --policy" command), never a delivery. ${SIGN}`,
  },
  {
    id: 'requests-allow-offline',
    label: 'Requests: Allow to an offline machine, Retry delivery',
    hint: `Allow a request of thinkcentre: the policy is signed and recorded here but thinkcentre cannot be reached: its row says Not delivered with one line "thinkcentre is offline: signed, not delivered", Retry delivery and a Details fold. The first two retries find it still offline (the line says so, the button stays), the third delivers it: a toast and the row leaves. While it reads Not delivered the row is answered: its checkbox is disabled (tooltip says why) and it has no Allow or Deny. ${SIGN}`,
  },
  {
    id: 'requests-allow-offline-restarted',
    label: 'Requests: Allow offline, the daemon restarted',
    hint: `Allow a request of thinkcentre (offline): Retry delivery answers that the daemon restarted and holds nothing to send again: the line says so, the terminal command is in Details and the button becomes Copy command. ${SIGN}`,
  },
  {
    id: 'requests-allow-stale-base',
    label: 'Requests: Allow, the target changed after the read (stale base)',
    hint: `Allow a request of thinkcentre: its policy is read (version 4), signed as version 5, then thinkcentre refuses the delivery because it is at version 7 now (another admin machine signed). The row says Not delivered with the cause and the next step IN the row, and the button Reload and allow again (no Retry: the same document would be refused again); the line above the table says the same. ${SIGN}`,
  },
  {
    id: 'requests-allow-install-refused',
    label: 'Requests: Allow, the target refuses the document',
    hint: `Allow a request of thinkcentre: it ANSWERS the delivery and refuses (its clock is 4 min behind). The row says Not delivered with the reason and the command that reads what it holds (Copy command); never "See Details". ${SIGN}`,
  },
  {
    id: 'requests-allow-asleep',
    label: 'Requests: Allow, the target is asleep',
    hint: `Allow a request of thinkcentre: a wake packet got no answer. The row says it did not wake with Retry delivery (the daemon kept the policy); the first retry finds it still asleep, the second delivers. ${SIGN}`,
  },
  {
    id: 'requests-read-none',
    label: 'Requests: Allow, the machine holds no policy',
    hint: `Allow a request of thinkcentre: its policy is READ first (it holds none, version 0), so the Allow builds from nothing and the result line says "thinkcentre has no policy yet (version 0): this change builds from nothing." ${SIGN}`,
  },
  {
    id: 'requests-read-unreachable',
    label: 'Requests: Allow, the machine cannot be read',
    hint: `Allow a request of thinkcentre: its policy cannot be read now (unreachable). Nothing is signed; the card says why and offers "Sign on the last verified copy without reading thinkcentre" (a copy of version 3 is held here) next to "Read again and allow". Choosing the copy signs, and the result says it was NOT read. ${SIGN}`,
  },
  {
    id: 'requests-read-unreachable-nocopy',
    label: 'Requests: Allow, the machine cannot be read and no copy is held',
    hint: `Allow a request of thinkcentre, alone or in a batch with mac-m2 (select several rows): thinkcentre cannot be read and this machine holds no copy of its policy. Nothing is signed; the dialog says why and offers NO way to sign on a copy (it could only be refused), only "Read again". A batch also reads mac-m2, which answers. ${SIGN}`,
  },
  {
    id: 'requests-read-old-build',
    label: 'Requests: Allow, the machine runs an old build',
    hint: `Allow a request of thinkcentre: it does not know the policy-read message. Nothing is signed; the card says to update it with \`machine cli update\` and offers the explicit choice to sign on the copy of version 3 held here. ${SIGN}`,
  },
  {
    id: 'requests-read-stale',
    label: 'Requests: Allow, the policy moved on after the read',
    hint: `Allow a request of thinkcentre: the read gives version 4, then the daemon refuses the Allow because thinkcentre is at version 5 (another admin machine signed meanwhile): the card shows the stale-base refusal with "reload the page and allow it again". ${SIGN}`,
  },
  {
    id: 'requests-peer-too-old',
    label: 'Requests: a peer too old',
    hint: `mac-m2 does not know the requests-peek frame: one line "mac-m2 needs an update: its requests are not shown." with the command in its Details, instead of an empty list (no unlock needed). ${SIGN}`,
  },
  {
    id: 'requests-truncated',
    label: 'Requests: 130 refused groups',
    hint: `mac-m2 answers its 100 newest refused groups of 130 and says so in its section (no unlock needed). ${SIGN}`,
  },
  {
    id: 'requests-deny-refused',
    label: 'Requests: Deny refused',
    hint: `Deny a request of mac-m2 (no unlock needed): mac-m2 refuses (midgard2 is not a notice recipient) and the sentence says what to run. Deny of this machine's own request works. ${SIGN}`,
  },
  {
    id: 'requests-only-refused',
    label: 'Requests: only refused requests',
    hint: `Nothing waits: every row is Refused earlier, at different times (Asked sorts them, newest first). Allow opens the confirmation; Deny hides the row in this browser (nothing is sent), Show hidden (N) brings it back. thinkcentre adds its own rows at once. ${SIGN}`,
  },
  {
    id: 'requests-only-waiting',
    label: 'Requests: only waiting requests',
    hint: `Callers wait on every machine, nothing was refused earlier: every row is Waiting with its countdown. Tick several rows: Allow signs one policy per machine, Deny asks one reason for all. ${SIGN}`,
  },
  {
    id: 'requests-many-rows',
    label: 'Requests: 60 refused rows and held ones',
    hint: `60 refused rows on this machine from 1 minute to 5 days old, plus held requests: sort Asked, filter the state, search a command, tick the header box and Deny to hide them all. ${SIGN}`,
  },
  {
    id: 'requests-refused-hide',
    label: 'Requests: refused rows to hide',
    hint: `Refused rows on every machine and nothing waiting: Deny hides one (kept in this browser, per machine; nothing is signed or sent), Show hidden (N) brings them all back. The peers' rows are listed at once. ${SIGN}`,
  },
  {
    id: 'requests-network-mixed',
    label: 'Requests: network states (offline, too old)',
    hint: `Four peers, one cause each: thinkcentre online, mac-m2 offline (last seen 5 h ago), pc-wfollonier offline (never seen directly), pi-lab reachable but too old to list its requests. ${SIGN}`,
  },
  {
    id: 'requests-network-online',
    label: 'Requests: every machine online',
    hint: `thinkcentre and mac-m2 answer and are reachable directly: the quiet case of the strip of the other machines. ${SIGN}`,
  },
  {
    id: 'requests-bad-placeholder',
    label: 'Requests: a command the policy cannot hold',
    hint: `Allow the request of mac-m2 for "git <name>" (the passphrase signs it): the derivation refuses it (an angle bracket must belong to a complete typed word). The failure is recorded in the audit log: the dialog or the card says so. ${SIGN}`,
  },
  {
    id: 'requests-expiring',
    label: 'Requests: a held request that expires',
    hint: `Two held requests: "uname -a" ends 25 s after the scenario starts, "systemctl status nginx" waits long. When the countdown reaches "expired" the row has no live checkbox (disabled, its tooltip says why) and no Allow or Deny; the other stays selectable. The 10 s refresh of the page then removes it (a real daemon forgets it), so it stays visible for a few seconds only: look right after the countdown ends. ${SIGN}`,
  },
  {
    id: 'requests-actor-commands',
    label: 'Requests: commands with an actor (sample)',
    hint: 'Nine sample commands of the actors "task", "flow" and "queue" wait on this machine: closed field lists, free text, open JSON and no payload. Compare the 5 displays with "Command with actor (sample)" in the dock. Allow opens a look-alike: nothing is signed.',
  },
];

interface RequestsSetsScenario {
  id: RequestsSetsSeedName;
  label: string;
  hint: string;
}

// The sets of commands that callers asked for in ONE request (allow-set-request.md, slice 3): one card per set with a checkbox per entry. A set grants nothing until a policy is signed.
const requestsSets: RequestsSetsScenario[] = [
  {
    id: 'requests-set-waiting',
    label: 'Requests: a set of commands waits',
    hint: `One card for "task remote" (5 entries, asked by thinkcentre), every box ticked: the last hint is permanent, flagged as asked by the caller. Untick an entry, pick the lifetime (the caller's hints or one for all), press Allow: one policy is signed. ${SIGN}`,
  },
  {
    id: 'requests-set-partly-renew',
    label: 'Requests: a set partly to renew',
    hint: `thinkcentre holds "flow remote" with one entry per status (listed at once, no unlock needed; the passphrase only signs an Allow). The card says which entries need a look (renew needed, different shell) and leaves them unticked; already allowed, declined and refused ones cannot be ticked. ${SIGN}`,
  },
  {
    id: 'requests-set-resolved',
    label: 'Requests: resolve two sets',
    hint: `Two sets on this machine. Allow the first with its last entry unticked (it is marked declined, the card says so), Deny the second with a reason: both leave the page. ${SIGN}`,
  },
  {
    id: 'requests-set-error',
    label: 'Requests: a set that ended meanwhile',
    hint: `The set was withdrawn by its caller: Allow signs, then the mark is refused (a warning with Mark again), and Deny shows the sentence of the machine. thinkcentre cannot read its sets (a warning line above the table, no unlock needed). ${SIGN}`,
  },
  {
    id: 'requests-after-allow',
    label: 'Requests: the table after an Allow',
    hint: `Refused: a long command with an env prefix and machine --version; two sets on this machine, 18 commands (todo factory box setup) and 13 that wait 167 h 17 min (flow remote). Allow machine --version, then Allow the 18 commands of the open set: the banner, the Installed card in the open row and the Actions column must stay inside the table (the layout check does it). ${SIGN}`,
  },
  {
    id: 'requests-sets-unreadable',
    label: 'Requests: the daemon does not know sets',
    hint: 'The daemon of this machine is older than the page: no set is listed and a warning says to run machine cli update. The rest of the page works.',
  },
  {
    id: 'requests-set-aliases',
    label: 'Requests: a set whose entries use command aliases',
    hint: 'The set "flow remote" has entries that use <@flow> and <@sbx> (and one that does not): the page shows the tag of an alias. ' + SIGN,
  },
  {
    id: 'requests-set-proposed-aliases',
    label: 'Requests: a set that proposes 4 command aliases',
    hint: 'The set "sbx on mac-m2" defines <@git>, <@node>, <@npm> and <@sbx>; only <@sbx> is used by an entry. Open the row: everything is ticked (the Whole set box is whole), the three unused aliases say so with the command that defines them from a terminal. Untick one box: the Whole set box and the row say "n of m ticked". Tick the box of the row: everything inside is ticked. ' + SIGN,
  },
  {
    id: 'requests-local-peer',
    label: 'Requests: a peer in policy mode local',
    hint: 'thinkcentre manages its own allow list (policy mode local, MACH-161): one held request and one set "task remote" asked there (listed with no unlock). Shows what the page offers for a machine that only its own local passphrase can allow. ' + SIGN,
  },
  {
    id: 'requests-local-mixed',
    label: 'Requests: a machine in policy mode local, refused + waiting + set',
    hint: 'thinkcentre manages its own allow list (MACH-233, T5): a REFUSED request from yoga6 (cmd "machine status", 3 h ago), a WAITING request and a WAITING set. Allow is disabled on each with the reason written on the row and a copy block with the command to run there; the refused row has Hide (not Deny). Choose thinkcentre in the machine filter. ' + SIGN,
  },
  {
    id: 'requests-local-self',
    label: 'Requests: this machine in policy mode local',
    hint: 'This machine (midgard2) manages its own allow list (policy mode local, MACH-161): one held request and one set on its own page. ' + SIGN,
  },
  {
    id: 'requests-set-expiring',
    label: 'Requests: a set that expires',
    hint: `One set "task remote" ends 25 s after the scenario starts: when its countdown reaches "expired" the row has no live checkbox (disabled, its tooltip says why) and no Allow or Deny. The 10 s refresh of the page then removes it (a real daemon forgets it), so it stays visible for a few seconds only: look right after the countdown ends. ${SIGN}`,
  },
  {
    id: 'requests-set-flow-13',
    label: 'Requests: a set of 13 commands (flow remote)',
    hint: `The set "flow remote" asked by yoga6: 13 commands, one shell, nine with parameters that accept any value, one that starts a job. Tick the set and press Allow: the dialog shows a busy line while the policy is read, then one summary line, the shell once, the "also matches" legend once and the commands. ${SIGN}`,
  },
];

// The global the page-side signer reads to use a FAKE extension in the real page (dev server only, see dsl-lib-machine lib/signer/signerRoute.ts SCENARIO_GLOBAL). Browser-safe: no import.
const SIGNER_SCENARIO_GLOBAL = '__MACHINE_SIGNER_SCENARIO__';
const clearSignerScenario = (): void => void Reflect.deleteProperty(globalThis, SIGNER_SCENARIO_GLOBAL);
const setSignerScenario = (value: { mode: 'absent' | 'present'; passphrase?: string; outdated?: boolean; noClockBound?: boolean }): void => void Reflect.set(globalThis, SIGNER_SCENARIO_GLOBAL, value);

// The builds of the fake extension (dsl-lib-machine lib/signer fakePort.ts FAKE_EXTENSION_VERSION and signerRoute.ts OUTDATED_SCENARIO_VERSION: the literals are repeated here, this folder imports nothing).
const SCENARIO_CURRENT_BUILD = '2026.12.19-415-06297457';
const SCENARIO_OLD_BUILD = '2026.12.18-300-aaaaaaaa';
const RELOAD_HINT = 'The Reload click of chrome://extensions is played by the dock: pick "Signer extension: present (fake)" (the page keeps what it last read), then press Check again.';

const signerScenarios: readonly ScenarioDef[] = [
  signerPairLocalScenario(SCENARIO_PASSPHRASE),
  {
    id: 'signer-extension-absent',
    label: 'Signer extension: absent',
    hint: 'Signing only with the extension is ON and the browser does not report it: press Allow on a row, the dialog shows the blocking notice with the install steps (the folder is not provided yet) and Check again (it stays absent here).',
    pages: ['/requests'],
    create: () => {
      setSignerScenario({ mode: 'absent' });
      return { routes: requestsRoutes(requestsSeed('requests-two-peers', Date.now())) };
    },
  },
  {
    id: 'signer-extension-present',
    label: 'Signer extension: present (fake)',
    hint: `Signing only with the extension is ON and a FAKE extension answers (it holds the scenario key, no popup window exists): press Allow on a row, there is no passphrase field and the button reads Sign with extension. ${SCENARIO_PASSPHRASE} stays inside the fake.`,
    pages: ['/requests'],
    create: () => {
      setSignerScenario({ mode: 'present', passphrase: SCENARIO_PASSPHRASE });
      return { routes: requestsRoutes(requestsSeed('requests-two-peers', Date.now())) };
    },
  },
  {
    id: 'signer-extension-outdated',
    label: 'Signer extension: older than the page',
    hint: `The paired fake extension is an older build (it does not sign "reading the policy of a machine"): press Allow on a row, the dialog shows "Your signer extension is out of date", no clickable Sign, and the steps: Update the extension (the folder here is a mock: nothing is written), copy the chrome://extensions address from the copy block of the banner and paste it in a Chrome tab, Reload, Check again. ${RELOAD_HINT}`,
    pages: ['/requests'],
    create: () => {
      setSignerScenario({ mode: 'present', passphrase: SCENARIO_PASSPHRASE, outdated: true });
      return { routes: { ...requestsRoutes(requestsSeed('requests-two-peers', Date.now())), ...extensionInstallRoutes({ installed: SCENARIO_OLD_BUILD, expected: SCENARIO_CURRENT_BUILD, canRefresh: true }) } };
    },
  },
  {
    id: 'signer-extension-no-clockbound',
    label: 'Signer extension: current build without the date check',
    hint: `The paired fake extension reports the current build and every domain, but its status carries no date check (an extension older than the clock bound, MACH-240): press Allow on a row, the dialog shows "Your signer extension is out of date" with the sentence "This build is older than the page: it cannot protect you from a wrong date, so this page will not sign anything dated with it (the machine command line still works)", no clickable Sign, and the steps (Update, Reload, Check again). No passphrase is asked: nothing is signed. ${RELOAD_HINT}`,
    pages: ['/requests'],
    create: () => {
      setSignerScenario({ mode: 'present', passphrase: SCENARIO_PASSPHRASE, noClockBound: true });
      return { routes: { ...requestsRoutes(requestsSeed('requests-two-peers', Date.now())), ...extensionInstallRoutes({ installed: SCENARIO_CURRENT_BUILD, expected: SCENARIO_CURRENT_BUILD, canRefresh: true }) } };
    },
  },
  {
    id: 'signer-extension-refreshed',
    label: 'Signer extension: folder updated, Reload waiting',
    hint: `The extension folder already holds the needed build (the Update was done) but the loaded extension is still the older one: the banner says only the Reload is left. ${RELOAD_HINT}`,
    pages: ['/requests'],
    create: () => {
      setSignerScenario({ mode: 'present', passphrase: SCENARIO_PASSPHRASE, outdated: true });
      return { routes: { ...requestsRoutes(requestsSeed('requests-two-peers', Date.now())), ...extensionInstallRoutes({ installed: SCENARIO_CURRENT_BUILD, expected: SCENARIO_CURRENT_BUILD, canRefresh: true }) } };
    },
  },
  {
    id: 'signer-extension-outdated-no-update',
    label: 'Signer extension: older, the module cannot update it',
    hint: 'Same older extension, but the module ships no prebuilt extension and has no repository next to it: there is no Update button, the banner says why and the fix (update machine).',
    pages: ['/requests'],
    create: () => {
      setSignerScenario({ mode: 'present', passphrase: SCENARIO_PASSPHRASE, outdated: true });
      return { routes: { ...requestsRoutes(requestsSeed('requests-two-peers', Date.now())), ...extensionInstallRoutes({ installed: SCENARIO_OLD_BUILD, expected: SCENARIO_CURRENT_BUILD, canRefresh: false }) } };
    },
  },
];

// The Networks page (MACH-197): the named networks of this machine and the switch of the active one.
const networkScenarios: ReadonlyArray<{ id: NetworksSeedName; label: string; hint: string }> = [
  { id: 'networks-two', label: 'Networks: vissigen (active) and home', hint: 'vissigen is active (laptop and nas pinned), home pins laptop and midgard2, default has no file. midgard2 is pinned only in home: with vissigen active it reads "not on this network (pinned in: home)" with its fix. Switch to home: the page says before the click what changes (nas loses its pin), then shows the result and the reachability, first Checking, then the state measured with the new addresses.' },
  { id: 'networks-default-only', label: 'Networks: only default', hint: 'Only the network "default" exists (one pinned peer): nothing to switch to, the page says so and shows the command that creates a network.' },
  { id: 'networks-no-pins', label: 'Networks: a network with no pin', hint: 'default is active with a pinned peer, lab has a file and pins nothing: lab says so with the command that pins a peer, and its Switch says every machine is then reached with the address of the relay.' },
  { id: 'networks-damaged', label: 'Networks: a damaged file, daemon down', hint: 'connections-broken.json cannot be read (its cause and fix are shown, no Switch on it) and the daemon does not answer (reachability is not shown, with the reason).' },
];

const ALL_SCENARIOS: readonly ScenarioDef[] = [
  ...candidacies.map((s) => ({
    id: s.id,
    label: s.label,
    hint: s.hint,
    pages: ['/candidacies'],
    // A fresh state at every call: picking the scenario again, or Reset, starts again from the seed.
    // The page also holds "Add a machine": every scenario answers its three routes (a window never opened) so that it reads a state instead of a 404.
    create: () => ({
      routes: { ...candidaciesRoutes(s.seed, () => Date.now() / 1000, s.writeDelayMs === undefined ? {} : { writeDelayMs: s.writeDelayMs }), ...introductionRoutes('introduction-open', () => Date.now() / 1000) },
    }),
  })),
  ...introductions.map((s) => ({
    id: s.id,
    label: s.label,
    hint: s.hint,
    pages: ['/candidacies'],
    // The relay part of the page is the empty one (nothing pending): what is shown here is the window above it.
    // The approval of the machine that joined uses the throwaway admin key and the machines of a relay scenario (mac-m2 joins, thinkcentre is trusted): the window routes override the relay ones they share.
    create: () => ({ routes: { ...candidaciesRoutes(empty as CandidaciesState, () => Date.now() / 1000), ...introductionRoutes(s.id, () => Date.now() / 1000, approveResultDelivered as CandidaciesState) } }),
  })),
  ...allowed.map((s) => ({
    id: s.id,
    label: s.label,
    hint: s.hint,
    pages: ['/allowed'],
    create: () => ({ routes: allowedRoutes(allowedSeed(s.id, Date.now())) }),
  })),
  ...requests.map((s) => ({
    id: s.id,
    label: s.label,
    hint: s.hint,
    pages: ['/requests'],
    create: () => ({ routes: requestsRoutes(requestsSeed(s.id, Date.now())) }),
  })),
  {
    id: 'requests-long-command',
    label: 'Requests: a long command',
    hint: `This machine and thinkcentre each hold a request whose command is longer than 80 characters (listed at once, no unlock needed): see the Allow form of the card, the batch bar and the dialog with it. ${SIGN}`,
    pages: ['/requests'],
    create: () => ({ routes: requestsRoutes(requestsLongSeed(Date.now())) }),
  },
  {
    id: 'requests-history',
    label: 'Requests: a history to clear',
    hint: `Ten entries in "History of this machine" (after several approvals): Clear history hides them in this browser (the audit log is untouched), Show cleared (10) brings them back. ${SIGN}`,
    pages: ['/requests'],
    create: () => ({ routes: requestsRoutes(requestsHistorySeed(Date.now())) }),
  },
  {
    id: 'requests-notices',
    label: 'Requests: notices of another machine',
    hint: `thinkcentre cannot be reached (one line says why) but it reported a held and a refused request earlier: they are listed at once, without unlocking the key, with a "Reported" badge (its tooltip says the information comes from the notice of that machine, not read just now). The other machines answer live. Unlock to sign an Allow: no relay is configured and thinkcentre cannot be reached, so the policy is signed and recorded here and the result says it is OFFLINE (not delivered yet, with the exact command), not installed. ${SIGN}`,
    pages: ['/requests'],
    create: () => ({ routes: requestsRoutes(requestsNoticesSeed(Date.now())) }),
  },
  {
    id: 'activity-several',
    label: 'Activity: every outcome, long texts',
    hint: 'Read-only: one row of every outcome (ran with exit 0 and 1, refused, denied, deadline, timeout, connection-lost, error, an admin action that failed), a long command and long details. The filters and the pages are not mocked: every filter shows the same rows.',
    pages: ['/activity'],
    create: () => ({
      routes: {
        [`GET ${MODULE_PREFIX}/activity`]: () => ({ body: activitySeveralSeed(Date.now()) }),
        // The tab counts of the manifest (the shell reads them whatever page is faked): a fake 0, never the real backend.
        [`GET ${MODULE_PREFIX}/requests`]: () => ({ status: 200, body: { count: 0 } }),
        [`GET ${MODULE_PREFIX}/candidacies`]: () => ({ status: 200, body: { count: 0 } }),
      },
    }),
  },
  ...networkScenarios.map((s) => ({
    id: s.id,
    label: s.label,
    hint: s.hint,
    pages: ['/networks'],
    create: () => ({ routes: networksRoutes(s.id) }),
  })),
  ...requestsSets.map((s) => ({
    id: s.id,
    label: s.label,
    hint: s.hint,
    pages: ['/requests'],
    create: () => ({ routes: requestsRoutes(requestsSetsSeed(s.id, Date.now())) }),
  })),
  ...machines.map((s) => ({
    id: s.id,
    label: s.label,
    hint: s.hint,
    pages: ['/'],
    create: () => ({ routes: machinesRoutes(machinesSeed(s.id)) }),
  })),
  ...signerScenarios,
];

// Picking any scenario starts from "no fake extension": only the two signer scenarios above set it again.
export const SCENARIOS: readonly ScenarioDef[] = ALL_SCENARIOS.map((s) => ({
  ...s,
  create: () => {
    clearSignerScenario();
    return s.create();
  },
}));

