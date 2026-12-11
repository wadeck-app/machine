import { describeInput } from '@wadeck-app/machine-webcrypto';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import type { AllowContext, AllowPrepared } from './allowFlow.js';
import type { LifetimeChoice } from './lifetimeChoice.js';

/**
 * Everything of the Allow dialog that is not its question: ONE folded Details (decision 124). `renewalLine` is the summary of a renewal (what it replaces and with which limits), if any.
 */
export function allowDetailNotes(input: { machineName: string; shell: string; inputDecl: InputDeclaration | undefined; renewalLine: string | undefined; prepared: AllowPrepared; context: AllowContext; choice: LifetimeChoice }): string[] {
  const { machineName, shell, inputDecl, renewalLine, prepared, context, choice } = input;
  return [
    `Machine: ${machineName}`,
    `Shell: ${shell}`,
    ...(renewalLine !== undefined ? [renewalLine] : []),
    // The entry accepts a payload on stdin because the caller declared it: said before the passphrase, the owner decides.
    ...(inputDecl !== undefined ? [`The entry accepts a payload on stdin, as the caller declared it: ${describeInput(inputDecl)}.`] : []),
    `Policy version ${prepared.fromVersion} -> ${prepared.toVersion}. Every trusted peer may then run ${prepared.defaultCount} command${prepared.defaultCount === 1 ? '' : 's'} on ${machineName}.`,
    ...(prepared.peersWithOwnList.length > 0 ? [`Not affected (their own list): ${prepared.peersWithOwnList.join(', ')}.`] : []),
    context.delivery === 'install' ? `Signed here, then installed on ${machineName} (this machine).` : `Signed here, then sent to ${machineName} directly, or stored in its relay inbox when it is not reachable.`,
    ...(context.delivery === 'inbox' && context.noticeRecipients !== undefined
      ? [`The list of machines that receive request notices (information only, no right) goes with it${context.noticeRecipients.current === null ? ': none exists yet, a new one naming this machine is signed' : ' (the one already signed on this machine)'}.`]
      : []),
    ...(choice.kind !== 'permanent' && choice.kind !== 'once' && choice.kind !== 'custom' ? ['A duration counts from the moment you sign.'] : []),
  ];
}
