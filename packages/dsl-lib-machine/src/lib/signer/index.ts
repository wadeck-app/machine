export { PortError, STATUS_TIMEOUT_MS, detectVia, type Detection, type DetectState, type ExtensionPort, type PortFailureCode, type SendOptions } from './port.js';
export { createChromePort, type ChromeLike } from './chromePort.js';
export { createFakeExtensionPort, generateFakeKey, type FakeBehavior, type FakeExtension, type FakeKey, type PopupDecision, type UnlockOutcome } from './fakePort.js';
export { NOTHING_SIGNED, SIGN_TIMEOUT_MS, SignerError, createExtensionBodySigner, withSigner, type SignerErrorCode, type SignerIdentity } from './bodySigner.js';
export { SCENARIO_GLOBAL, SETTING_KEY, signerRoute, type RouteSnapshot, type ScenarioSigner } from './signerRoute.js';
export { BUILD_COMMAND, DEFAULT_FOLDER, installSteps, pairSteps } from './guide.js';
export { PAIR_TIMEOUT_MS, pairExtension } from './pairing.js';
