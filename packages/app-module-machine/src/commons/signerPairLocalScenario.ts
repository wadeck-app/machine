import { machinesRoutes } from './machinesMock.js';
import { machinesSeed } from './machinesSeeds.js';
import type { ScenarioDef } from './scenarioList.js';

// MACH-242: this machine manages its own allow list (policy mode local) and the signer extension is installed but not paired: press Pair on the Machine page. It used to end with
// "... manages its own allow list ... nothing was signed" (the pairing asked the Allow context, which a machine in mode local refuses). BROWSER-SAFE, imports only types of the list.
// Registered in scenarioList.ts (signerScenarios): the passphrase of the fixture is passed in, the list owns it.

const SIGNER_SCENARIO_GLOBAL = '__MACHINE_SIGNER_SCENARIO__';

export const signerPairLocalScenario = (passphrase: string): ScenarioDef => ({
  id: 'signer-extension-unpaired-local',
  label: 'Signer extension: not paired, this machine in policy mode local',
  hint: `This machine (midgard2) manages its own allow list (policy mode local) and the FAKE signer extension is installed but not paired: press Pair on the Signer extension line, the badge reads Paired and no word about an allow list appears. Scenario key: passphrase ${passphrase}, trusted by nothing; it stays inside the fake.`,
  pages: ['/'],
  create: () => {
    Reflect.set(globalThis, SIGNER_SCENARIO_GLOBAL, { mode: 'present', passphrase, unpaired: true });
    return { routes: machinesRoutes(machinesSeed('self-allow-list-local')) };
  },
});
