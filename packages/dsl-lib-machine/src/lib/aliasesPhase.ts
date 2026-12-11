import type { AliasChange, AliasesContext, AliasesResult, AliasPreview } from './aliasesFlow.js';
import type { AuditNote } from './adminFailure.js';

/** Where the Aliases dialog is: reading the context, refused before any signature, the form, the confirmation of a removal, or the outcome of a change. */
export type AliasesPhase =
  | { kind: 'loading' }
  | { kind: 'refused'; message: string; auditNote?: AuditNote }
  | { kind: 'form'; context: AliasesContext; hint: string | undefined }
  | { kind: 'remove'; context: AliasesContext; hint: string | undefined; change: AliasChange; preview: Extract<AliasPreview, { ok: true }> }
  | { kind: 'done'; result: AliasesResult };
