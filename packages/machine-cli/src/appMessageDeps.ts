import { join } from 'node:path';
import type { MessageRightsBody } from '@wadeck-app/machine-core';
import { AppMessageDedupeStore } from './appMessageDedupe.js';
import type { AppMessageHandlers } from './appMessageHandlers.js';
import { readAppMessageSettings } from './appMessageSettings.js';
import { readMessageRights } from './messageRightsStore.js';

// What the peer service needs to receive `app-message` frames (distributed-mode.md plan step 6): the persistent dedupe, the admin-signed rights, the keys of the
// registered machines and the handlers registered by code. Built once per daemon: the dedupe store holds the in-flight ids in memory.

export interface AppMessageDeps {
  dedupe: Pick<AppMessageDedupeStore, 'consume'>;
  /** The message-rights manifest in force here; undefined when none is stored (every message is then refused with the fix). Throws, naming the file, when it cannot be used. */
  rights: () => MessageRightsBody | undefined;
  /** The registered identity key of a machine, undefined when this machine does not know it. A revoked machine is not in the directory. */
  resolveOrigin: (uuid: string) => { publicKey: string; serial: number } | undefined;
  handlers: Pick<AppMessageHandlers, 'get' | 'topics'>;
  /** Display names in refusals and in the fix command. */
  nameOf?: (uuid: string) => string;
}

export interface MakeAppMessageDepsOptions {
  configDir: string;
  /** Epoch seconds. */
  now: () => number;
  /** The pinned admin public key. Throws, naming the fix, while this machine is not enrolled. */
  adminPublicKey: () => string;
  directory: { find(uuid: string): { identityPublicKey: string } | undefined };
  handlers: AppMessageHandlers;
  nameOf?: (uuid: string) => string;
}

export const appMessageHandledFile = (configDir: string): string => join(configDir, 'app-message-handled.json');

/** Throws (naming the file and the fix) when the handled-id store is corrupt: the daemon does not start with an empty one. */
export function makeAppMessageDeps(options: MakeAppMessageDepsOptions): AppMessageDeps {
  const dedupe = new AppMessageDedupeStore(appMessageHandledFile(options.configDir), {
    now: options.now,
    // read per use: a changed setting applies without a restart
    get cap(): number {
      return readAppMessageSettings(options.configDir).maxHandledMessageIds;
    },
  });
  return {
    dedupe,
    rights: () => readMessageRights(options.configDir, options.adminPublicKey())?.body,
    resolveOrigin: (uuid) => {
      const peer = options.directory.find(uuid);
      return peer === undefined ? undefined : { publicKey: peer.identityPublicKey, serial: 0 };
    },
    handlers: options.handlers,
    ...(options.nameOf !== undefined ? { nameOf: options.nameOf } : {}),
  };
}
