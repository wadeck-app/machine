import { ALIASES_DOMAIN } from '../aliases.js';
import { DOCUMENT_DOMAIN_V2, POLICY_DOMAIN, REGISTRATION_DOMAIN, REVOCATION_DOMAIN } from '../documents.js';
import { NOTICE_RECIPIENTS_DOMAIN } from '../noticeRecipients.js';
import { REQUESTS_LIST_DOMAIN } from '../requestsList.js';
import type { SummaryDomain } from './domains.js';
import { KEEP_CHOICES, type KeepChoice } from './messages.js';
import type { Summary } from './summaryTypes.js';

// What each signature costs the human, as data (spec browser-signer-extension.md 4.4, 15 and the "Resolved by recommendation" section).
// Two questions: is a click in the extension window needed (always), and is the passphrase asked again (only for what widens rights).

export interface DomainRule {
  /** `always`: every body of the domain widens; `never`: none does; `by-content`: the summary says (a policy that allows nothing, a document kind). */
  widening: 'always' | 'never' | 'by-content';
  /** May the page ask for this domain on a timer (the 15 s requests-list pull)? No: no automatic signing (open question 12). */
  timerPull: boolean;
}

export const DOMAIN_RULES: Readonly<Record<SummaryDomain, DomainRule>> = {
  [POLICY_DOMAIN]: { widening: 'by-content', timerPull: false },
  [REGISTRATION_DOMAIN]: { widening: 'always', timerPull: false },
  [REVOCATION_DOMAIN]: { widening: 'never', timerPull: false },
  [ALIASES_DOMAIN]: { widening: 'never', timerPull: false },
  [DOCUMENT_DOMAIN_V2]: { widening: 'by-content', timerPull: false },
  [NOTICE_RECIPIENTS_DOMAIN]: { widening: 'never', timerPull: false },
  [REQUESTS_LIST_DOMAIN]: { widening: 'never', timerPull: false },
  // E4: both derive pair secrets and introduce a machine: they widen, whatever the content.
  'approve-candidacy': { widening: 'always', timerPull: false },
  distribute: { widening: 'always', timerPull: false },
};

export interface SignDecision {
  /** Always a click on Sign in the extension window, for this one signature (user requirement 2026-12-06: no automatic signing). */
  click: 'per-signature';
  /** `every-time`: the passphrase is typed for this signature ("Ask every time" semantics); `unlock-window`: an unlocked key within its window is enough. */
  passphrase: 'every-time' | 'unlock-window';
  /** A widening item is not on screen: Sign stays disabled until the human has expanded the whole list. */
  requireFullView: boolean;
  /** Plain reasons the window can show next to the Sign button. */
  reasons: string[];
}

export function decide(summary: Pick<Summary, 'widens' | 'omittedWidening' | 'blind' | 'domain'>): SignDecision {
  const reasons: string[] = [];
  const rule = DOMAIN_RULES[summary.domain];
  const widens = rule.widening === 'always' || (rule.widening === 'by-content' && summary.widens);
  if (widens) reasons.push('This signature widens rights: the passphrase is asked for it, whatever the unlock window');
  else reasons.push('This signature grants no right: an unlocked key within its window is enough, and the click is still needed');
  if (summary.blind) reasons.push('Part of the document is sealed and cannot be shown here: check the kind, the addressee and the id');
  const requireFullView = summary.omittedWidening > 0;
  if (requireFullView) reasons.push(`${summary.omittedWidening} granted ${summary.omittedWidening === 1 ? 'item is' : 'items are'} not shown: show the full list before signing`);
  return { click: 'per-signature', passphrase: widens ? 'every-time' : 'unlock-window', requireFullView, reasons };
}

const keepRank = (keep: KeepChoice): number => (keep === 'ask' ? 0 : Number(keep));

export interface KeepChangeDecision {
  decision: 'free' | 'needs-click';
  reason: string;
}

/**
 * `setKeepUnlocked` from the page (open question 18): the page may keep or shorten the window with no click (it can only make the key safer); a longer
 * window needs a click in the extension window, because an agent could otherwise ask for one hour.
 */
export function decideKeepChange(current: KeepChoice, requested: KeepChoice): KeepChangeDecision {
  if (!KEEP_CHOICES.includes(current) || !KEEP_CHOICES.includes(requested)) throw new Error(`decideKeepChange: unknown choice (${String(current)} -> ${String(requested)})`);
  if (keepRank(requested) <= keepRank(current)) return { decision: 'free', reason: 'the window is kept or shortened' };
  return { decision: 'needs-click', reason: 'a longer window needs a click in the extension window: the page cannot lengthen it by message' };
}
