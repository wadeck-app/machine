import type { PolicyBody, SignedDocument, SignedPolicy } from '@wadeck-app/machine-core';
import { canonicalize, signingInput, type Json } from '../canonical.js';
import { DOCUMENT_DOMAIN_V2, POLICY_DOMAIN, sealedPolicyDocument } from '../documents.js';
import { hex, sha256 } from '../keys.js';
import { NOTICE_RECIPIENTS_DOMAIN, sealedNoticeRecipientsDocument, type SignedNoticeRecipients } from '../noticeRecipients.js';
import { signBody, verifyBody } from '../signed.js';
import { decide, type SignDecision } from './decide.js';
import { parsePageMessage, type ManyItem, type ManyResult, type ManySealItem, type ManySignItem,type MessageRefusal, type SignManyPageMessage, type SignManyReply } from './messages.js';
import { summarize } from './summary.js';
import { esc, type Summary, type SummaryLine } from './summaryTypes.js';

// `sign-many` (protocol 2, spec browser-signer-extension.md section 19): every document of ONE user action (a policy, its sealed inbox copy, the notice list and its seal,
// for one or several machines) is shown in ONE window and signed by ONE click. A seal cannot be proposed by the page: its content (and its id) depend on the signature of the
// document it seals, so the extension builds it itself, after signing, from what the human read. The summary of every signature is built from its canonical body, like `sign`.

/** What the window needs beyond the per-document summaries: the short, human-readable account of the whole action. */
export interface ManyView {
  /** The ONE sentence of the action, built here from the bodies (never from the label of the page). */
  headline: string;
  /** Something signed here grants or extends a right. */
  widens: boolean;
  /**
   * The lines to read above Sign, cut at COMMAND_CHARS with a visible mark. Compared with a previous policy: EVERY change (added, changed old -> new, removed), no
   * limit. Without one: the granted commands (`<shell> "text"`), at most MAX_VISIBLE_COMMANDS.
   */
  commands: Array<{ text: string; widens: boolean }>;
  /** Entries the previous policy already had, not in `commands`. */
  unchanged: number;
  /** Why a policy is not compared with a previous one (one line); null when it is, or when it is the first version. */
  noComparison: string | null;
  /** Granted commands that are not in `commands` (they are in the details): said, never silent. Never counts what does not change (unchanged, removed, blocked). */
  moreCommands: number;
  /** Signatures plus seals: the number in the fold `Details (N documents)`. */
  documents: number;
  /** One entry per signed or sealed document, for the closed fold. */
  details: Array<{ title: string; lines: SummaryLine[]; notShown: string[] }>;
}

export interface PreparedMany {
  message: SignManyPageMessage;
  /** The canonical JSON of what will be built from (the message without its label, and the time): what the digest covers. */
  canonical: string;
  /** SHA-256 of the canonical inputs, hex: the Sign click carries it (review H3). */
  digest: string;
  view: ManyView;
  decision: SignDecision;
  pageLabel: string | null;
  /** Epoch seconds from the extension clock: the issue time of every sealed document. The page does not choose it. */
  now: number;
}

export interface BaselineChoice {
  baseline?: PolicyBody;
  noBaselineReason?: string;
}

export interface ManyOptions {
  now: number;
  adminKeyId: string;
  adminPublicKey: string;
  /** The previous policy to compare with: the extension's own storage, or a signed one the page sent (`previous`) that the caller VERIFIED. Default: none. */
  baselineFor?: (body: PolicyBody, previous: ManySignItem['previous']) => BaselineChoice | Promise<BaselineChoice>;
  /** Items shown per list in the details. Default 30; `Infinity` for the full list. */
  maxItemsPerSection?: number;
}

export const MAX_VISIBLE_COMMANDS = 3;
export const COMMAND_CHARS = 240;
const CUT_MARK = ' ... (cut: full text in the details)';
const SIGN_MANY_DOMAIN = 'machine/signer-operation/sign-many/v1';

const refuse = (code: MessageRefusal['code'], field: string, message: string): MessageRefusal => ({ ok: false, code, field, message });
const cut = (text: string): string => (text.length <= COMMAND_CHARS ? text : `${text.slice(0, COMMAND_CHARS)}${CUT_MARK}`);

/**
 * The line of an entry of a summary is `<shell> exact|typed "<text>" | <lifetime>...`: what the owner reads is `<shell> "<text>"`. The text is the escaped JSON string of the summary
 * (ASCII only, quotes escaped), so its end is the first quote that is not escaped.
 */
function entryCommand(line: string): string {
  const open = line.indexOf(' "');
  if (open < 0) {
    return line;
  }
  let i = open + 2;
  while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1;
  const shell = line.slice(0, line.indexOf(' '));
  return `${shell} ${line.slice(open + 1, i + 1)}`;
}
const short = (uuid: string): string => uuid.slice(0, 8);
const commandsOf = (n: number): string => `${n} ${n === 1 ? 'command' : 'commands'}`;

/** The seal line of the details: the extension builds the content itself, so nothing in it is hidden from the human. */
function sealLines(item: ManySealItem, signedTitle: string | undefined): SummaryLine[] {
  const what = item.docKind === 'policy' ? 'policy' : 'notice list';
  const lines: SummaryLine[] = [
    { kind: 'title', indent: 0, text: `Sealed ${what} copy for machine ${item.to}`, widens: false },
    { kind: 'note', indent: 0, text: `Built in this extension from ${item.of === undefined ? 'the stored, already signed list' : `the signature above (${signedTitle ?? 'item'})`} and sealed to the identity key of machine ${item.to} (${esc(item.recipientIdentityPublicKey)}): it holds nothing else`, widens: false },
  ];
  return lines;
}

/** What this signature changes, short: a removal only restricts, so it is not announced here (the details have it). The machine is named only when the action covers several. */
function headlinePart(summary: Summary, target: string, named: boolean): string {
  const b = summary.baseline;
  const where = named ? ` on machine ${short(target)}` : '';
  if (b === undefined || b === null) {
    return `Allow ${commandsOf(summary.widenCount)}${where}`;
  }
  const parts = [b.added > 0 ? `Adds ${commandsOf(b.added)}` : 'Adds no command'];
  if (b.changed > 0) {
    parts.push(`changes ${b.changed}`);
  }
  if (b.removed > 0) {
    parts.push(`removes ${b.removed}`);
  }
  // A widening change is already counted in "changes": what is left are peer lists, blocks, aliases.
  const other = b.otherWidened - summary.lines.filter(l => l.widens && l.change?.startsWith('Changed')).length;
  if (other > 0) {
    parts.push(`${other} other ${other === 1 ? 'right' : 'rights'} widened`);
  }
  return `${parts.join(', ')}${where}`;
}

/**
 * One `sign-many` message in, everything the window needs out. The message is parsed again; every stored signed list is verified with the pinned admin key BEFORE a human is asked.
 */
export async function prepareMany(message: SignManyPageMessage, options: ManyOptions): Promise<{ ok: true; prepared: PreparedMany } | MessageRefusal> {
  const parsed = parsePageMessage(message);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.message.type !== 'sign-many') {
    return refuse('unknown-type', 'type', `prepareMany needs a "sign-many" message (got "${parsed.message.type}")`);
  }
  const m = parsed.message;
  if (m.adminKeyId !== options.adminKeyId) {
    return refuse('key-mismatch', 'adminKeyId', `adminKeyId ${m.adminKeyId} is not the admin key this extension is paired with (${options.adminKeyId}): use the page of the machine that owns that key`);
  }
  for (let i = 0; i < m.items.length; i++) {
    const item = m.items[i] as ManyItem;
    if (item.kind === 'seal' && item.signed !== undefined && !(await verifyBody(NOTICE_RECIPIENTS_DOMAIN, item.signed as never, options.adminPublicKey))) {
      return refuse('bad-signature', `items[${i}].signed`, `items[${i}].signed: the list of notice recipients is not signed by the admin key this extension is paired with (the pinned admin key): the page was given altered data, or this is another network. Nothing was signed; reload the page and check \`machine admin show\``);
    }
  }
  const details: ManyView['details'] = [];
  const decisions: SignDecision[] = [];
  const headlines: Array<{ summary: Summary; target: string }> = [];
  const otherTitles: string[] = [];
  const commands: ManyView['commands'] = [];
  let moreCommands = 0;
  let unchanged = 0;
  let noComparison: string | null = null;
  let widens = false;
  const policies = m.items.filter(i => i.kind === 'sign' && i.domain === POLICY_DOMAIN).length;
  const titles: Array<string | undefined> = [];
  for (const item of m.items) {
    if (item.kind === 'seal') {
      const lines = sealLines(item, item.of === undefined ? undefined : titles[item.of]);
      details.push({ title: lines[0]?.text ?? 'Sealed copy', lines, notShown: [] });
      titles.push(undefined);
      continue;
    }
    const choice = item.domain === POLICY_DOMAIN && options.baselineFor !== undefined ? await options.baselineFor(item.body as unknown as PolicyBody, item.previous) : {};
    const summary = summarize(item.domain, item.body, { now: options.now, ...(options.maxItemsPerSection === undefined ? {} : { maxItemsPerSection: options.maxItemsPerSection }), ...choice });
    const decision = decide(summary);
    decisions.push(decision);
    widens = widens || summary.widens;
    const title = summary.lines.find(l => l.kind === 'title')?.text ?? summary.domain;
    titles.push(title);
    details.push({ title, lines: summary.lines, notShown: summary.notShown });
    if (item.domain === POLICY_DOMAIN) {
      const { target, baseVersion } = item.body as unknown as PolicyBody;
      headlines.push({ summary, target });
      const where = policies > 1 ? `[${short(target)}] ` : '';
      if (summary.baseline === undefined || summary.baseline === null) {
        if (baseVersion > 0 && choice.noBaselineReason !== undefined) {
          noComparison = `${where}${choice.noBaselineReason}`;
        }
        for (const line of summary.lines) {
          if (line.kind !== 'entry' || !line.widens) {
            continue;
          }
          if (commands.length < MAX_VISIBLE_COMMANDS) {
            commands.push({ text: cut(entryCommand(line.text)), widens: true });
          } else {
            moreCommands += 1;
          }
        }
      } else {
        unchanged += summary.baseline.unchanged;
        for (const line of summary.lines) {
          if (line.change !== undefined) {
            commands.push({ text: cut(`${where}${line.change}`), widens: line.widens });
          }
        }
      }
      // Only what is granted and not on screen: the unchanged, removed and blocked commands that are cut from the details are not "more commands" (MACH-106).
      moreCommands += summary.omittedWidening;
    } else {
      otherTitles.push(title);
    }
  }
  // The policies carry the sentence of the action; a list that rides along (notice recipients) is in the details. Without a policy, the titles of what is signed.
  const sentences = headlines.map(h => headlinePart(h.summary, h.target, headlines.length > 1));
  if (sentences.length === 0) {
    sentences.push(...otherTitles);
  }
  const headline = sentences.length === 0 ? `Seal ${m.items.length} documents` : sentences.length > 3 ? `${sentences.slice(0, 3).join('; ')}; and ${sentences.length - 3} more` : sentences.join('; ');
  // Each distinct reason once. The first reason of `decide` (widening or not) is replaced by ONE for the whole action.
  const reasons = [widens ? 'This action widens rights: check what is granted before you click Sign' : 'This action grants no right'];
  for (const d of decisions) for (const r of d.reasons.slice(1)) if (!/granted items? (is|are) not shown/.test(r) && !reasons.includes(r)) {
    reasons.push(r);
  }
  const omittedWidening = decisions.reduce((n, d) => n + (d.requireFullView ? 1 : 0), 0);
  const hidden = details.reduce((n, d) => n + d.lines.filter(l => l.kind === 'omitted').length, 0);
  if (omittedWidening > 0) {
    reasons.push(`Some granted items are not shown (${hidden === 0 ? 'cut' : `${hidden} list${hidden === 1 ? '' : 's'} cut`}): show the full list before signing`);
  }
  const { label, ...inputs } = m;
  const canonical = canonicalize({ ...inputs, now: options.now } as unknown as Json);
  const digest = hex(await sha256(signingInput(SIGN_MANY_DOMAIN, JSON.parse(canonical) as Json)));
  return {
    ok: true,
    prepared: {
      message: m,
      canonical,
      digest,
      view: { headline, widens, commands, moreCommands, unchanged, noComparison, documents: m.items.length, details },
      decision: { click: 'per-signature', requireFullView: omittedWidening > 0, reasons },
      pageLabel: label ?? null,
      now: options.now,
    },
  };
}

/**
 * After the click: signs every `sign` item and builds every seal with the unlocked key. Throws (with the fix) when the key is not the pinned one or a result does not verify; the
 * caller answers `internal` and returns nothing, so a failure in the middle leaves the page with no signature at all.
 */
export async function executeMany(prepared: PreparedMany, key: { privateKey: CryptoKey }, options: Pick<ManyOptions, 'adminKeyId' | 'adminPublicKey'>): Promise<Extract<SignManyReply, { ok: true }>> {
  const m = prepared.message;
  if (m.adminKeyId !== options.adminKeyId) {
    throw new Error(`the key is not the pinned admin key: the request names ${m.adminKeyId}, this extension is paired with ${options.adminKeyId}. Nothing was signed`);
  }
  const results: ManyResult[] = [];
  const signedAt: Array<{ body: Record<string, Json>; signature: string } | undefined> = [];
  for (const item of m.items) {
    if (item.kind === 'sign') {
      const signed = await signBody(item.domain, item.body as Record<string, never>, key.privateKey);
      if (!(await verifyBody(item.domain, signed as never, options.adminPublicKey))) {
        throw new Error('the signature did not verify with the pinned admin key');
      }
      const entry = { body: signed.body as Record<string, Json>, signature: signed.signature };
      signedAt.push(entry);
      results.push({ kind: 'signed', signed: entry });
      continue;
    }
    signedAt.push(undefined);
    const source = item.of === undefined ? item.signed : signedAt[item.of];
    if (source === undefined) {
      throw new Error('internal: a seal refers to a document that was not signed: nothing is returned');
    }
    const document: SignedDocument =
      item.docKind === 'policy'
        ? ((await sealedPolicyDocument(source as unknown as SignedPolicy, prepared.now, key.privateKey, item.recipientIdentityPublicKey)) as SignedDocument)
        : ((await sealedNoticeRecipientsDocument(source as unknown as SignedNoticeRecipients, item.to, prepared.now, key.privateKey, item.recipientIdentityPublicKey)) as SignedDocument);
    if (!(await verifyBody(DOCUMENT_DOMAIN_V2, document as never, options.adminPublicKey))) {
      throw new Error('a sealed document did not verify with the pinned admin key: nothing is returned');
    }
    results.push({ kind: 'sealed', document });
  }
  return { v: 2, ok: true, results };
}
