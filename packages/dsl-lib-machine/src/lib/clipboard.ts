import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

export type CopyNote = { ok: boolean; text: string };

export async function copyText(text: string): Promise<CopyNote> {
  try {
    if (navigator.clipboard === undefined) {
      throw new Error('this browser gives the page no clipboard');
    }
    await navigator.clipboard.writeText(text);
    return { ok: true, text: 'Command copied.' };
  } catch (e) {
    return { ok: false, text: `Could not copy (${getErrorMessage(e)}): select the command and copy it by hand.` };
  }
}
