import { proposeGenericEntry, type GenericProposal } from '@wadeck-app/machine-webcrypto';

// The generic proposal of a held request recognised as read-only (user rule 2026-12-05): the typed template that stands for every variant of the same read.
// Only a proposal: the card pre-selects it, the owner can switch back to the exact command, and either way the signature is the usual Allow one. No React, no I/O.

export type AllowScope = 'generic' | 'exact';

/** The proposal for a request, or undefined: nothing to generalise, not recognised, a renewal (the entry that exists is replaced as it is), a cut command. */
export function genericOf(row: { shell?: string; command?: string; renewal?: unknown; commandTruncated?: boolean }): GenericProposal | undefined {
  if (row.shell === undefined || row.command === undefined || row.renewal !== undefined || row.commandTruncated === true) {
    return undefined;
  }
  return proposeGenericEntry(row.shell, row.command);
}

/** The text the Allow signs: the template for the generic scope (when there is one), else the command that was asked. */
export function entryTextOf(row: { shell?: string; command: string; renewal?: unknown; commandTruncated?: boolean }, scope: AllowScope): string {
  return (scope === 'generic' ? genericOf(row)?.template : undefined) ?? row.command;
}

/** What the template accepts and refuses, in ONE line (the validator of the target checked each line). */
export function previewLine(proposal: GenericProposal): string {
  const accepts = proposal.sampleAccepted.length > 0 ? `Accepts ${proposal.sampleAccepted.join(', ')}.` : '';
  const refuses = proposal.sampleRefused.length > 0 ? `Refuses ${proposal.sampleRefused.join(', ')}.` : '';
  return [accepts, refuses].filter((part) => part !== '').join(' ');
}
