import { attachmentSupportRefusal, getErrorMessage } from '@wadeck-app/machine-core';
import { logSettingsFile } from './logSettings.js';
import { FileAttachmentSupportStore } from './logStores.js';

// Which targets are proven to support attachments (attachments.md section 12), as the daemon keeps it: learned from the log catch-up of each peer and kept in
// <configDir>/log/attachment-support.json, so a sleeping machine keeps what it last said.

export interface AttachmentSupportDeps {
  configDir: string;
  /** The machines that apply a message submitted here: the other machines of the log. */
  targets: () => string[];
  /** Exchanges the log catch-up with these machines now; one that does not answer is left as it was. */
  ask: (uuids: string[]) => Promise<void>;
  nameOf: (uuid: string) => string;
  log: (line: string) => void;
}

export interface AttachmentSupport {
  /** A peer sent a catch-up message with or without the field. Never throws. */
  heard: (uuid: string, supports: boolean) => void;
  /** Why a submit with files must be refused; undefined when every target is proven. Throws, naming the file, on a damaged record. */
  refusal: () => Promise<{ message: string; fix: string } | undefined>;
}

/** Throws, naming the file, when the record is damaged. */
export function createAttachmentSupport(deps: AttachmentSupportDeps): AttachmentSupport {
  const store = new FileAttachmentSupportStore(deps.configDir);
  store.read();
  const unproven = (): string[] => {
    const known = new Set(store.read());
    return deps.targets().filter((uuid) => !known.has(uuid));
  };
  return {
    heard(uuid, supports) {
      try {
        const known = store.read();
        if (known.includes(uuid) !== supports) {
          store.write(supports ? [...known, uuid] : known.filter((k) => k !== uuid));
        }
      } catch (e) {
        deps.log(`[warn] attachments: what ${deps.nameOf(uuid)} supports was not kept: ${getErrorMessage(e)}`);
      }
    },
    async refusal() {
      let missing = unproven();
      if (missing.length > 0) {
        // an updated machine that is awake and not heard from yet answers now
        await deps.ask(missing);
        missing = unproven();
      }
      return attachmentSupportRefusal(missing.map(deps.nameOf), logSettingsFile(deps.configDir));
    },
  };
}
