// Copy a command for the person to paste in a terminal: the outcome is said in a sentence (success, or why and what to do), never silent.

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export type CopyNote = { ok: boolean; text: string };

export async function copyText(text: string): Promise<CopyNote> {
  try {
    if (navigator.clipboard === undefined) {
      throw new Error('this browser gives the page no clipboard');
    }
    await navigator.clipboard.writeText(text);
    return { ok: true, text: 'Command copied.' };
  } catch (e) {
    return { ok: false, text: `Could not copy (${errorText(e)}): select the command and copy it by hand.` };
  }
}
