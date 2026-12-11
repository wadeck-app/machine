import { extensionInstall } from './extensionInstall.js';
import { errorBody } from './errorBody.js';

// `GET /extension-install`: where to build and load the signer extension. A plain read route: no daemon, no key, nothing written.

interface ReplyLike {
  code(status: number): ReplyLike;
  send(body: unknown): unknown;
}

interface RouteContext {
  registerRoute(method: string, subPath: string, handler: (req: unknown, reply: ReplyLike) => unknown): void;
}

export function registerExtensionInstallRoute(ctx: RouteContext, configDir: () => string, startFolder: () => string = () => process.cwd()): void {
  ctx.registerRoute('GET', '/extension-install', (_req, reply) => {
    try {
      return reply.code(200).send(extensionInstall(configDir(), startFolder()));
    } catch (err) {
      return reply.code(500).send(errorBody(500, 'internal', `could not work out the extension folder: ${err instanceof Error ? err.message : String(err)}`));
    }
  });
}
