import base from './scenarioSeeds/approval-codes-recallable.json';
import aliasLists from './scenarioSeeds/machines-aliases.json';
import noticeLists from './scenarioSeeds/machines-notices.json';
import type { DeliveryPlan, MachinesState, PeerEntry, SignedAliasesWire, SignedNoticeRecipientsWire } from './machinesState.js';
import type { SignedRegistrationWire } from './routeContracts.js';

// The initial states of the Machines scenarios, built from the FAKE material of the Candidacies seeds (admin machine, its placeholder key file, the registrations of two
// peers signed with a fake key): nothing here belongs to a real network. BROWSER-SAFE.

const admin = base.admin;
const registrations = base.trusted as SignedRegistrationWire[];
const registrationOf = (name: string): SignedRegistrationWire => {
  const found = registrations.find((r) => r.body.name === name);
  if (found === undefined) {
    throw new Error(`the seed approval-codes-recallable.json holds no registration of "${name}": the machines seeds are built from it`);
  }
  return found;
};

// Fake key ids (32 hex characters, a visible pattern: not the id of any real key).
const THINKCENTRE: PeerEntry = {
  registration: registrationOf('thinkcentre'),
  keyId: '0123456789abcdef0123456789abcdef',
  reachableState: 'direct',
  reachable: 'directly reachable',
  receivesNotices: true,
  listHeldText: '',
};
const MAC_M2: PeerEntry = {
  registration: registrationOf('mac-m2'),
  keyId: 'fedcba9876543210fedcba9876543210',
  reachableState: 'unknown',
  reachable: 'not reachable now: documents go through the relay inbox',
  receivesNotices: false,
  listHeldText: '',
};

// The serial of the revocation of mac-m2 in `peer-revoked-earlier`.
const REVOKED_SERIAL = 3;

// The signed network aliases of the scenarios (machines-aliases.json: signed by the throwaway scenario key, rewritten by `WRITE_SEEDS=1`).
const aliasList = (name: 'alias-set' | 'alias-remove'): SignedAliasesWire => structuredClone(aliasLists[name]) as SignedAliasesWire;

// The signed list of notice recipients of the Notices scenarios (machines-notices.json: this machine and thinkcentre; signed by the throwaway scenario key, rewritten by `WRITE_SEEDS=1`).
const noticeList = (name: 'default' | 'self' = 'default'): SignedNoticeRecipientsWire => structuredClone(noticeLists[name]) as SignedNoticeRecipientsWire;

const state = (peers: PeerEntry[], plan: DeliveryPlan, revoked: MachinesState['revoked'] = [], networkAliases: SignedAliasesWire | null = null): MachinesState => ({
  admin: { ...admin },
  adminKeyFile: base.adminKeyFile,
  peers: peers.map((p) => ({ ...p })),
  revoked,
  heldVersion: 1_795_800_000,
  plan,
  networkAliases,
});

export const MACHINES_SEED_NAMES = ['only-this-machine', 'two-trusted-peers', 'peer-revoked-earlier', 'revoke-delivered', 'revoke-partial', 'revoke-offline', 'revoke-failed', 'relay-unreachable', 'rename-delivered', 'rename-partial', 'rename-offline', 'rename-failed', 'rename-self-delivered', 'alias-set', 'alias-remove', 'alias-conflict', 'alias-partial', 'alias-offline', 'self-allow-list-local', 'notices-set', 'notices-partial', 'notices-offline', 'notices-failed', 'notices-none', 'notices-only-this-machine'] as const;

export type MachinesSeedName = (typeof MACHINES_SEED_NAMES)[number];

/** A fresh copy of the seed: the mock mutates nothing, but the state is never shared between two scenarios either. */
export function machinesSeed(name: MachinesSeedName): MachinesState {
  switch (name) {
    case 'only-this-machine':
      return state([], 'delivered');
    case 'two-trusted-peers':
      return state([THINKCENTRE, MAC_M2], 'delivered');
    case 'peer-revoked-earlier':
      return state([THINKCENTRE], 'delivered', [{ uuid: MAC_M2.registration.body.uuid, serial: REVOKED_SERIAL }]);
    case 'revoke-delivered':
      return state([THINKCENTRE, MAC_M2], 'delivered');
    case 'revoke-partial':
      return state([THINKCENTRE, MAC_M2], 'partial');
    // No relay: the peer that stays (mac-m2, not reachable now) is offline; nothing keeps the revocation for it.
    case 'revoke-offline':
      return state([THINKCENTRE, MAC_M2], 'offline');
    case 'revoke-failed':
      return state([THINKCENTRE, MAC_M2], 'failed');
    case 'relay-unreachable':
      return state([THINKCENTRE, MAC_M2], 'relay-unreachable');
    case 'rename-delivered':
      // The network list holds `tc` for mac-m2 and `work` for thinkcentre: renaming mac-m2 to `work` is refused, `tc` is its own alias.
      return state([THINKCENTRE, MAC_M2], 'delivered', [], aliasList('alias-set'));
    // THIS machine (midgard2) is renamed: its rename is told to both peers, who take the document directly. The network list holds `tc` for mac-m2 and `work` for thinkcentre.
    case 'rename-self-delivered':
      return state([THINKCENTRE, MAC_M2], 'delivered', [], aliasList('alias-set'));
    case 'rename-partial':
      return state([THINKCENTRE, MAC_M2], 'mixed');
    // No relay: thinkcentre takes the documents directly, the renamed mac-m2 cannot be reached (offline).
    case 'rename-offline':
      return state([THINKCENTRE, MAC_M2], 'offline');
    case 'rename-failed':
      return state([THINKCENTRE, MAC_M2], 'failed');
    // The network list holds `tc` for mac-m2 and `work` for thinkcentre.
    case 'alias-set':
      return state([THINKCENTRE, MAC_M2], 'delivered', [], aliasList('alias-set'));
    case 'alias-remove':
      return state([THINKCENTRE, MAC_M2], 'delivered', [], aliasList('alias-remove'));
    // The same network list: setting `tc` for thinkcentre is refused (it already points to mac-m2); `thinkcentre` and `think-centre` are refused (a name, a lookalike).
    case 'alias-conflict':
      return state([THINKCENTRE, MAC_M2], 'delivered', [], aliasList('alias-set'));
    case 'alias-partial':
      return state([THINKCENTRE, MAC_M2], 'mixed');
    case 'alias-offline':
      return state([THINKCENTRE, MAC_M2], 'offline');
    // This machine took its allow list over (policy mode local): the column says so, the peers stay not reported.
    case 'self-allow-list-local':
      return { ...state([THINKCENTRE, MAC_M2], 'delivered'), policyMode: 'local' };
    // The Notices scenarios: this machine and thinkcentre receive the notices of the requests held elsewhere; the delivery of a new list is the one the scenario plans.
    case 'notices-set':
      return { ...state([THINKCENTRE, MAC_M2], 'delivered'), noticeRecipients: noticeList() };
    case 'notices-partial':
      return { ...state([THINKCENTRE, MAC_M2], 'mixed'), noticeRecipients: noticeList() };
    case 'notices-offline':
      return { ...state([THINKCENTRE, MAC_M2], 'offline'), noticeRecipients: noticeList() };
    case 'notices-failed':
      return { ...state([THINKCENTRE, MAC_M2], 'failed'), noticeRecipients: noticeList() };
    // No list was ever signed here: nobody receives, the page says what to run.
    case 'notices-none':
      return { ...state([THINKCENTRE, MAC_M2], 'delivered'), noticeRecipients: null };
    case 'notices-only-this-machine':
      return { ...state([], 'delivered'), noticeRecipients: noticeList('self') };
  }
}
