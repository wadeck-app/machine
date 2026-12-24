import { expectedExtensionVersion, extensionInstall } from './extensionInstall.js';
import { ExtensionRefreshError, installedExtensionVersion, refreshAbility, refreshExtension, type BuildRequest, type EmbeddedExtension } from './extensionRefresh.js';
import { EMBEDDED_EXTENSION } from './extensionEmbedded.generated.js';
import { checkModuleHeader } from './guard.js';
import { errorBody } from './errorBody.js';
import { OpenChromeError, SIGNER_EXTENSION_ID, extensionsPageUrl, openChromeAt } from './openChrome.js';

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
  /** Opens chrome://extensions/?id=<id> in Chrome on this machine (default: through the OS). */
  openChrome?: (id: string) => Promise<{ launcher: string; url: string }>;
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
      if (refusal !== undefined) return reply.code(refusal.status).send(errorBody(refusal.status, 'module_header', refusal.error));
      const body = typeof req === 'object' && req !== null ? (req as { body?: unknown }).body : undefined;
      const origin = typeof body === 'object' && body !== null ? (body as { origin?: unknown }).origin : undefined;
      try {
        const install = extensionInstall(configDir(), startFolder());
        const result = await refreshExtension(configDir(), origin as string, { embedded: deps.embedded, repoRoot: install.repoRoot, ...(deps.runBuild !== undefined ? { runBuild: deps.runBuild } : {}) });
        return reply.code(200).send(result);
      } catch (err) {
        if (err instanceof ExtensionRefreshError) return reply.code(err.status).send(errorBody(err.status, err.kind, err.message));
        return reply.code(500).send(errorBody(500, 'internal', `could not refresh the extension: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
    { effect: 'write' },
  );

  // A GET so that the page can offer a real link (ctrl+click, middle click, new tab). Starts Chrome on THIS machine on the extensions page, so it must not be triggerable by
  // another site: only a request the browser marks Sec-Fetch-Site same-origin (a click in this page) or none (typed in the address bar) is served; the header cannot be set by a page.
  // The address is built here from the fixed extension id, never from the request. The answer is plain text (a string: the reply of the module has no header API; it is what a new tab shows): one line, or the reason and the steps.
  ctx.registerRoute(
    'GET',
    '/extension-open',
    async (req, reply) => {
      const url = extensionsPageUrl(SIGNER_EXTENSION_ID);
      const page = (status: number, lines: string[]) => reply.code(status).send(lines.join('\n\n'));
      const headers = typeof req === 'object' && req !== null ? (req as { headers?: Record<string, unknown> }).headers : undefined;
      const site = headers?.['sec-fetch-site'];
      if (site !== 'same-origin' && site !== 'none') {
        return page(403, [`Chrome was NOT started: this request came from ${typeof site === 'string' && site !== '' ? `"${site}"` : 'a client that did not say where it comes from'} (Sec-Fetch-Site), and only a click in the machine page itself is served.`, ...openByHand(url)]);
      }
      try {
        await (deps.openChrome ?? openChromeAt)(SIGNER_EXTENSION_ID);
        return page(200, ['Chrome was asked to open the extensions page. You can close this tab.']);
      } catch (err) {
        const status = err instanceof OpenChromeError ? err.status : 500;
        return page(status, [err instanceof Error ? err.message : String(err), ...openByHand(url)]);
      }
    },
    { effect: 'write' },
  );
}

const openByHand = (url: string): string[] => [`Open it yourself: in Chrome, open a new tab, paste ${url}, find the card "Machine signer" and click Reload (the circular arrow); then go back to the machine page and press Check again.`];

