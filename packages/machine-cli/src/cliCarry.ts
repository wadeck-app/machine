import { EXIT, type CommandContext } from './cliTypes.js';
import { resolveTrustedPeer } from './cliWake.js';
import { CarrySettingsError, carrySettingsFile, clearCarrySettings, readCarrySettings, updateCarrySettings, type CarrySettings } from './carrySettings.js';
import { loadNetwork } from './network.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { problem, usageFail } from './usageFail.js';
import { getErrorMessage } from '@wadeck-app/machine-core';

// `machine carry [on|off|exclude <machine>|include <machine>|--reset]` (carriers.md D-C10, Q1): the LOCAL switches of the carriers. ON by default. Owner command only:
// no peer or signed document can change them. The running daemon reads the file at every use, no restart.

const FORM = 'machine carry [on|off|exclude <machine>|include <machine>|--reset]';

function names(configDir: string, uuids: string[]): string[] {
  const directory = loadNetwork(configDir, Math.floor(Date.now() / 1000)).directory;
  return uuids.map((u) => `${directory.find(u)?.name ?? '(not a trusted peer now)'} (${u.slice(0, 8)})`);
}

export function carryDocument(configDir: string, s: CarrySettings): Record<string, unknown> {
  return { hold: s.hold, exclude: s.exclude, file: carrySettingsFile(configDir), setting: s.present };
}

/** The line of `machine status` (and nothing else): the switches, with the command that changes them. */
export function carryStatusLine(s: CarrySettings): string {
  const hold = s.hold ? `on, ${s.present ? 'setting' : 'default'}` : 'OFF, setting';
  // A reduced setting is shown on the screen of `status` (a [warn] line), the default is a fact for the log.
  const reduced = !s.hold || s.exclude.length > 0;
  return `${reduced ? '[warn] ' : ''}carry: this machine holds documents for other machines (${hold}); excluded as carrier: ${s.exclude.length === 0 ? 'nobody' : String(s.exclude.length)}; \`machine carry\` shows and changes it`;
}

function showText(configDir: string, s: CarrySettings): string {
  let excluded = 'nobody';
  if (s.exclude.length > 0) {
    try {
      excluded = names(configDir, s.exclude).join(', ');
    } catch {
      excluded = s.exclude.join(', ');
    }
  }
  return [
    'carriers: online machines keep sealed documents for the offline ones and hand them over when they come back',
    `  holds documents for other machines: ${s.hold ? `on${s.present ? ' (setting)' : ' (default)'}` : 'off (setting): this machine answers "not-a-carrier" and still receives its own documents'}`,
    `  never handed documents for a third machine: ${excluded}`,
    `  setting file: ${carrySettingsFile(configDir)}${s.present ? '' : ' (absent: defaults)'}`,
    'change it: machine carry off | on   machine carry exclude <machine> | include <machine>   machine carry --reset',
    'the running daemon applies a change at its next use, no restart',
    '',
  ].join('\n');
}

export async function runCarry(ctx: CommandContext): Promise<number> {
  const { args, rest, configDir, emit, fail } = ctx;
  const [word, ref] = rest;
  const bad = (cause: string) => usageFail(ctx, problem(cause, FORM));
  try {
    if (args.reset === true) {
      if (word !== undefined) {
        return bad('--reset stands alone: it deletes the setting.');
      }
      const removed = clearCarrySettings(configDir);
      emit({ ...carryDocument(configDir, readCarrySettings(configDir)), removed }, `${removed ? '[ok] the setting was deleted' : '[ok] no setting file'}: the defaults apply (hold documents for other machines: on, nobody excluded)\n`);
      return EXIT.ok;
    }
    let changed = false;
    if (word === undefined) {
      // show only
    } else if (word === 'on' || word === 'off') {
      if (ref !== undefined) {
        return bad(`unexpected argument "${ref}" for \`machine carry ${word}\`.`);
      }
      updateCarrySettings(configDir, { hold: word === 'on' });
      changed = true;
    } else if (word === 'exclude' || word === 'include') {
      if (ref === undefined) {
        return bad(`\`machine carry ${word}\` needs a machine.`);
      }
      const trusted = resolveTrustedPeer(ctx, ref, { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.peerOnly);
      if ('exit' in trusted) {
        return trusted.exit;
      }
      updateCarrySettings(configDir, word === 'exclude' ? { addExclude: trusted.peer.peerId } : { removeExclude: trusted.peer.peerId });
      changed = true;
    } else {
      return bad(`unknown word "${word}" for \`machine carry\`.`);
    }
    const s = readCarrySettings(configDir);
    emit(carryDocument(configDir, s), `${changed ? `[ok] saved${s.hold ? '' : ': this machine keeps no document for other machines any more; it still receives its own'}\n` : ''}${showText(configDir, s)}`);
    return EXIT.ok;
  } catch (e) {
    if (e instanceof CarrySettingsError) {
      return fail(getErrorMessage(e), EXIT.failure);
    }
    throw e;
  }
}
