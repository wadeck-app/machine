import { expectedExtensionVersion, extensionInstall } from './extensionInstall.js';
import { ExtensionRefreshError, installedExtensionVersion, refreshAbility, refreshExtension, type BuildRequest, type EmbeddedExtension } from './extensionRefresh.js';
import { EMBEDDED_EXTENSION } from './extensionEmbedded.generated.js';
import { checkModuleHeader } from './guard.js';
import { errorBody } from './errorBody.js';

// `GET /extension-install`: where the signer extension lives, the build this page expects (`expectedVersion`, or `versionProblem` saying why not), the build the folder holds
// now and whether the module can refresh it itself. `POST /extension-refresh`: the "Update the extension" button, which rewrites that folder (no terminal for the person).

interface ReplyLike {
  code(status: number): ReplyLike;
  send(body?: unknown): unknown;
}

interface RouteContext {
  registerRoute(method: string, subPath: string, handler: (req: unknown, reply: ReplyLike) => unknown, options?: { effect: 'read' | 'write' | 'sensitive' }): void;
}

export interface ExtensionRouteDeps {
  /** The prebuilt extension shipped inside the module (default: the one `npm run bundle` embedded; undefined in a source checkout). */
  embedded?: EmbeddedExtension | undefined;
  /** Runs the real build in a dev checkout (default: node scripts/build.mjs). */
  runBuild?: (request: BuildRequest) => Promise<void>;
}

export function registerExtensionInstallRoute(ctx: RouteContext, configDir: () => string, startFolder: () => string = () => process.cwd(), deps: ExtensionRouteDeps = { embedded: EMBEDDED_EXTENSION }): void {
  ctx.registerRoute('GET', '/extension-install', async (_req, reply) => {
    try {
      const install = extensionInstall(configDir(), startFolder());
      const expected = await expectedExtensionVersion(install.repoRoot);
      // No repository next to the module (the installed one): the build this page expects is the prebuilt one that ships with it, never a guess.
      const fromPrebuilt = expected.expectedVersion === undefined && deps.embedded !== undefined ? { expectedVersion: deps.embedded.version } : undefined;
      let installedVersion: string | undefined;
      let installedProblem: string | undefined;
      try {
        installedVersion = installedExtensionVersion(install.outFolder);
      } catch (e) {
        installedProblem = e instanceof Error ? e.message : String(e);
      }
      return reply.code(200).send({
        ...install,
        ...(fromPrebuilt ?? expected),
        ...(installedVersion !== undefined ? { installedVersion } : {}),
        ...(installedProblem !== undefined ? { installedProblem } : {}),
        ...refreshAbility({ embedded: deps.embedded, repoRoot: install.repoRoot }),
      });
    } catch (err) {
      return reply.code(500).send(errorBody(500, 'internal', `could not work out the extension folder: ${err instanceof Error ? err.message : String(err)}`));
    }
  });

  // A write route: it rewrites a folder of the config dir (no key, no passphrase, no network). The header keeps a stray form post out.
  ctx.registerRoute(
    'POST',
    '/extension-refresh',
    async (req, reply) => {
      const refusal = checkModuleHeader(req);
      if (refusal !== undefined) {
        return reply.code(refusal.status).send(errorBody(refusal.status, 'module_header', refusal.error));
      }
      const body = typeof req === 'object' && req !== null ? (req as { body?: unknown }).body : undefined;
      const origin = typeof body === 'object' && body !== null ? (body as { origin?: unknown }).origin : undefined;
      try {
        const install = extensionInstall(configDir(), startFolder());
        const result = await refreshExtension(configDir(), origin as string, { embedded: deps.embedded, repoRoot: install.repoRoot, ...(deps.runBuild !== undefined ? { runBuild: deps.runBuild } : {}) });
        return reply.code(200).send(result);
      } catch (err) {
        if (err instanceof ExtensionRefreshError) {
          return reply.code(err.status).send(errorBody(err.status, err.kind, err.message));
        }
        return reply.code(500).send(errorBody(500, 'internal', `could not refresh the extension: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
    { effect: 'write' },
  );
}
