import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileRoutes, defineScenarios, matchScenarioRoute, type ScenarioDefinition } from '@wadeck-app/app-core-sdk/scenarios';
import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { INTRODUCTION_SEED_NAMES } from '../../commons/candidaciesIntroductionMock.js';
import { ALLOWED_SEED_NAMES, REQUESTS_SEED_NAMES } from '../../commons/machinesRequestsSeeds.js';
import { REQUESTS_SETS_SEED_NAMES } from '../../commons/machinesRequestsSetsSeed.js';
import { MACHINES_SEED_NAMES } from '../../commons/machinesSeeds.js';
import { NETWORKS_SEED_NAMES } from '../../commons/networksMock.js';
import { SCENARIOS as scenarios, SCENARIO_PASSPHRASE } from '../../commons/scenarioList.js';
import { expectNoRealData } from './privacyScan.testUtil.js';
import { KEYS } from './seedBuilders.testUtil.js';

// The scenarios of the module (src/dsl-scenarios, dev-only mocks of two pages). The routes themselves are proved in candidaciesMock.test.ts and machinesMock.test.ts;
// here: the list, what the shell needs of each entry, that every route the views call is answered by the SDK's own matcher, that the throwaway admin key unlocks with the published passphrase and fails the way
// the page reports, and that nothing Node or real ships in the scenario code.

const CANDIDACY_SEEDS = [
  'empty',
  'one-pending',
  'several-pending',
  'pending-revoked-earlier',
  'pending-with-problems',
  'relay-error-503',
  'relay-unreachable-502',
  'internal-error-500',
  'approve-result-delivered',
  'approve-result-partial',
  'approve-result-offline',
  'approve-result-failed',
  'approve-result-refused',
  'approve-result-with-aliases',
  'approve-slow-sign',
  'approval-codes-recallable',
  'candidate-expired',
  'candidate-allow-list-admin',
  'candidate-allow-list-local',
  'candidate-allow-list-undeclared',
  // "Add a machine" (the acceptance window), listed after the relay candidacies of the page.
  ...INTRODUCTION_SEED_NAMES,
];

const CANDIDACY_ROUTES = [
  'GET /api/modules/machine/candidacies',
  'GET /api/modules/machine/admin-key',
  'GET /api/modules/machine/approve-context/33333333-3333-4333-8333-333333333333',
  'POST /api/modules/machine/candidacies/cand-mac-m2-01/approve',
  'POST /api/modules/machine/candidacies/cand-mac-m2-01/reject',
  'POST /api/modules/machine/approve-distribute',
  'POST /api/modules/machine/delivery-retry',
  'POST /api/modules/machine/approval-codes',
  'GET /api/modules/machine/admin-login',
  'POST /api/modules/machine/admin-login',
  'POST /api/modules/machine/admin-login/cancel',
  'GET /api/modules/machine/introduction',
  'POST /api/modules/machine/introduction',
  'POST /api/modules/machine/introduction/close',
];
const MACHINES_ROUTES = [
  'GET /api/modules/machine/machines',
  'GET /api/modules/machine/admin-key',
  'GET /api/modules/machine/revoke-context/33333333-3333-4333-8333-333333333333',
  'POST /api/modules/machine/revoke',
  'POST /api/modules/machine/delivery-retry',
];

const REQUESTS_ROUTES = [
  'GET /api/modules/machine/requests',
  'GET /api/modules/machine/machines',
  'GET /api/modules/machine/admin-key',
  'POST /api/modules/machine/requests/remote',
  'POST /api/modules/machine/deny',
  'POST /api/modules/machine/allow-sets/resolve',
  'GET /api/modules/machine/allow/self',
  'POST /api/modules/machine/allow',
  'POST /api/modules/machine/delivery-retry',
];

const list: readonly ScenarioDefinition[] = scenarios;
const onPage = (page: string): ScenarioDefinition[] => list.filter((s) => s.pages?.includes(page));

describe('the list of scenarios', () => {
  it('has a scenario per seed of the Candidacies page, of the Machines page and of the Requests page, nothing else', () => {
    expect(onPage('/candidacies').map((s) => s.id)).toEqual(CANDIDACY_SEEDS);
    expect(onPage('/').map((s) => s.id)).toEqual([...MACHINES_SEED_NAMES, 'signer-extension-unpaired-local']);
    expect(onPage('/requests').map((s) => s.id)).toEqual([...REQUESTS_SEED_NAMES, 'requests-long-command', 'requests-history', 'requests-notices', ...REQUESTS_SETS_SEED_NAMES, 'signer-extension-absent', 'signer-extension-present', 'signer-extension-outdated', 'signer-extension-no-clockbound', 'signer-extension-refreshed', 'signer-extension-outdated-no-update']);
    expect(list).toHaveLength(CANDIDACY_SEEDS.length + MACHINES_SEED_NAMES.length + REQUESTS_SEED_NAMES.length + REQUESTS_SETS_SEED_NAMES.length + 11 + ALLOWED_SEED_NAMES.length + NETWORKS_SEED_NAMES.length);
    expect(onPage('/allowed').map((s) => s.id)).toEqual([...ALLOWED_SEED_NAMES]);
    expect(onPage('/activity').map((s) => s.id)).toEqual(['activity-several']);
    expect(onPage('/networks').map((s) => s.id)).toEqual([...NETWORKS_SEED_NAMES]);
  });

  it('every scenario names its page (none is offered on a page it does not fit), has unique ids, a label and a one-line hint', () => {
    const ids = list.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of list) {
      expect(s.pages, s.id).toHaveLength(1);
      expect(s.label.trim(), s.id).not.toBe('');
      expect(s.label, s.id).not.toContain('\n');
      expect(s.hint?.trim() ?? '', s.id).not.toBe('');
      expect(s.hint, s.id).not.toContain('\n');
    }
  });

  it('create() answers every route of its page through the matcher of the SDK, and starts again at each call (Reset)', () => {
    for (const [page, routes] of [['/candidacies', CANDIDACY_ROUTES], ['/', MACHINES_ROUTES], ['/requests', REQUESTS_ROUTES]] as const) {
      for (const s of onPage(page)) {
        const compiled = compileRoutes(s.create().routes);
        for (const route of routes) {
          const [method, path] = route.split(' ') as [string, string];
          expect(matchScenarioRoute(compiled, method, path), `${s.id}: ${route}`).toBeDefined();
        }
        expect(s.create().routes, s.id).not.toBe(s.create().routes);
      }
    }
  });

  it('every route a view calls is one a scenario of its page answers', () => {
    const dir = fileURLToPath(new URL('../../dsl-views/', import.meta.url));
    const compiled = (page: string) => compileRoutes((onPage(page)[0] as ScenarioDefinition).create().routes);
    for (const [file, page] of [['candidacies.yaml', '/candidacies'], ['machines.yaml', '/'], ['requests.yaml', '/requests']] as const) {
      const text = readFileSync(`${dir}${file}`, 'utf8');
      // Typed entries (`$type: http`): a source url has no method (GET), an action url is "METHOD /path".
      const urls = [...text.matchAll(/\burl:\s*"?(?:(GET|POST|PUT|DELETE)\s+)?(\/api\/modules\/machine\/[^\s"'`?]*)/g)].map((m): [string, string, string] => [m[0], m[1] ?? 'GET', m[2] as string]);
      expect(urls.length, `${file} calls the backend`).toBeGreaterThan(0);
      for (const [, method, path] of urls) expect(matchScenarioRoute(compiled(page), method as string, path as string), `${file}: ${method} ${path}`).toBeDefined();
    }
  });

  it('is accepted by defineScenarios of the SDK, and src/dsl-scenarios/index.ts default-exports exactly that call (src/backend cannot import it: the module check forbids it)', () => {
    expect(defineScenarios(list)).toHaveLength(list.length);
    const wrapper = readFileSync(fileURLToPath(new URL('../../dsl-scenarios/index.ts', import.meta.url)), 'utf8');
    expect(wrapper).toMatch(/import \{ defineScenarios \} from '@wadeck-app\/app-core-sdk\/scenarios';/);
    expect(wrapper).toMatch(/export default defineScenarios\(SCENARIOS\);/);
  });

  it('a route no scenario defines is not answered (the shell then fails it with a 404 naming it, never sends it to the real backend)', () => {
    const compiled = compileRoutes((onPage('/candidacies')[0] as ScenarioDefinition).create().routes);
    expect(matchScenarioRoute(compiled, 'GET', '/api/modules/machine/allowed')).toBeUndefined();
  });

  // UX review 5: the shell reads the count of each tab of the manifest (the "indicator of menu:machine/<tab>") whatever page the scenario fakes; an unanswered one is a 404 in
  // the console of every scenario. The count of a scenario is a fake 0 or the pending number: never the real backend.
  it('every count route of the manifest tabs is answered by every scenario, with a number in the field the manifest names', () => {
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../../../manifest.json', import.meta.url)), 'utf8')) as { extensionPoints: Array<{ count?: { route: string; field: string } }> };
    const counts = manifest.extensionPoints.flatMap((p) => (p.count === undefined ? [] : [p.count]));
    expect(counts.map((c) => c.route).sort()).toEqual(['/candidacies', '/requests']);
    for (const s of list) {
      const routes = s.create().routes;
      const compiled = compileRoutes(routes);
      for (const c of counts) {
        const path = `/api/modules/machine${c.route}`;
        expect(matchScenarioRoute(compiled, 'GET', path), `${s.id}: ${path}`).toBeDefined();
        const handler = routes[`GET ${path}`] as NonNullable<(typeof routes)[string]>;
        const answer = handler({ method: 'GET', path, params: {}, query: new URLSearchParams(), body: undefined }) as { status?: number; body: Record<string, unknown> };
        // The error scenarios fail the candidacies source ON PURPOSE (503, 502, 500): their tab count fails the same way, which is the fact the scenario shows.
        if (s.id.includes('error') || s.id.includes('unreachable-502')) {
          continue;
        }
        expect(answer.status ?? 200, `${s.id}: ${path}`).toBe(200);
        expect(typeof answer.body[c.field], `${s.id}: ${path} ${c.field}`).toBe('number');
      }
    }
  });
});

describe('the throwaway admin key, as the page meets it', () => {
  it('is served by the scenarios: the published passphrase unlocks it (the key of the seeds), another one fails with the sentence of a wrong passphrase (the dialog shows it and stays open)', async () => {
    for (const [page, id] of [['/candidacies', 'one-pending'], ['/', 'two-trusted-peers']] as const) {
      const scenario = onPage(page).find((s) => s.id === id) as ScenarioDefinition;
      const handler = scenario.create().routes['GET /api/modules/machine/admin-key'];
      const answer = (handler as NonNullable<typeof handler>)({ method: 'GET', path: '/api/modules/machine/admin-key', params: {}, query: new URLSearchParams(), body: undefined });
      const file = (answer as { body: { file: string } }).body.file;
      const unlocked = await unlockAdminKey(file, SCENARIO_PASSPHRASE, { extractable: false });
      expect(unlocked.publicKey).toBe(KEYS.admin.publicKey);
      unlocked.lock();
      await expect(unlockAdminKey(file, 'a passphrase of at least twelve characters', { extractable: false })).rejects.toThrow('admin key file: wrong passphrase or damaged key file');
    }
  });
});

describe('what the scenario code ships', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const shipped = [
    'dsl-scenarios/index.ts',
    'commons/scenarioList.ts',
    ...readdirSync(`${root}commons`).filter((f) => /^(machines|candidacies|mock)[A-Za-z]*\.ts$/.test(f)).map((f) => `commons/${f}`),
  ];

  it('lists the files of the scenario code', () => {
    expect(shipped).toEqual(expect.arrayContaining(['dsl-scenarios/index.ts', 'commons/scenarioList.ts', 'commons/machinesMock.ts', 'commons/machinesSeeds.ts', 'commons/candidaciesMock.ts', 'commons/mockRoutes.ts']));
  });

  it.each(shipped)('%s imports no Node module and touches no Node global', (file) => {
    const text = readFileSync(`${root}${file}`, 'utf8');
    expect(text).not.toMatch(/from 'node:|require\(|\bimport\(/);
    expect(text).not.toMatch(/\b(process|Buffer|__dirname)\b\s*[.(\[]/);
    expect(text).not.toMatch(/from '(fs|path|os|child_process|crypto|http|net)'/);
  });

  it.each(shipped)('%s holds no real data of a network (made-up uuids, documentation addresses, no key-like string)', (file) => {
    // The names of the packages (`@wadeck-app/...`, in imports and comments) are not data.
    const text = readFileSync(`${root}${file}`, 'utf8').replace(/@wadeck-app\/[\w-]+(?:\/[\w-]+)*/g, '');
    expectNoRealData(text);
    expect(text.match(/[A-Za-z0-9_-]{40,}/g) ?? []).toEqual([]);
  });
});
