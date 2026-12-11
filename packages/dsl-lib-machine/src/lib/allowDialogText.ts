// The sentences of the Allow dialog: what the entry lets every trusted peer do, and until when.

/** The end of the sentence of the dialog, from the words of the lifetime (`lifetimeWords`): until you remove it, once, N times, until a time. */
export function untilPhrase(words: string): string {
  if (words === 'permanent, until you remove it') {
    return 'until you remove it';
  }
  if (words === 'allowed once') {
    return 'once (the next matching call, from any peer, uses it up)';
  }
  const times = /^allowed (\d+) times$/.exec(words);
  return times !== null ? `${times[1]} times` : words;
}

/** The ONE sentence of consequence: what the entry lets EVERY trusted peer do (not only the asker), byte for byte, and until when. */
export function consequenceText(machineName: string, words: string, generic: boolean): string {
  return `Every trusted peer may then run ${generic ? 'any command of this form' : 'exactly this command'} on ${machineName} ${untilPhrase(words)}.`;
}

/** The same sentence for a RENEWAL: the entry that exists is replaced (its counter starts again). */
export function renewalConsequenceText(machineName: string, entry: string, words: string): string {
  return `This renews the entry ${JSON.stringify(entry)} on ${machineName} (its counter starts again): every trusted peer may run exactly this command ${untilPhrase(words)}.`;
}
