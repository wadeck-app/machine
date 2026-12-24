import { agoText } from './agoText.js';
import type { AllowSet } from './allowSetFlow.js';

// How the page labels a set that was not read live (MACH-250): this machine asked and the machine has not answered, or the last time the machine was known to hold it. Plain words, no jargon.

/** The short label of the State cell: "Not delivered yet" or "As of 3 h ago". `nowS`: epoch seconds, this machine's clock. */
export function provenanceLabel(provenance: NonNullable<AllowSet['provenance']>, nowS: number): string {
  return provenance.kind === 'pending-delivery' ? 'Not delivered yet' : `As of ${agoText(nowS - provenance.at)}`;
}

/** The sentence of the open row: what it means and what Allow does meanwhile. */
export function provenanceNote(provenance: NonNullable<AllowSet['provenance']>, machine: string, nowS: number): string {
  return provenance.kind === 'pending-delivery'
    ? `You asked ${machine} for this ${agoText(nowS - provenance.at)} and it has not answered since. Allow signs the entries you tick now: ${machine} gets them when it is reachable.`
    : `${machine} did not answer: this is what it held ${agoText(nowS - provenance.at)}. Allow signs the entries you tick now: ${machine} gets them when it is reachable.`;
}
