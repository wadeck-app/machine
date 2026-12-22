// The types of the data every `$type: http` source of src/dsl-views reads (`response: <TypeName>`), checked by `app-core-cli check`.
// Only re-exports: the route and the view share ONE type, a type the backend does not declare yet is declared in the backend (never here).
export type { AllowedPage } from '../backend/allowed.js';
export type { RequestsPage } from '../backend/requests.js';
export type { MachinesPage } from '../backend/machinesPage.js';
// Browser-safe contract of `GET /candidacies`; src/backend/scenarioSeeds/routeContracts.test.ts proves at compile time that it matches the route.
export type { CandidaciesAnswer } from './routeContracts.js';
