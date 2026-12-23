/**
 * The sentences (`customerTracking`) J&T Express Mexico writes for a parcel reaching a hub or
 * leaving it for the next, in Spanish, in English and in Chinese. The page lists both under one label
 * ("En tránsito", "Shipped", "运送中"), so only the sentence tells them apart. Each is rebuilt from its own
 * words and the hubs it names in brackets. The other sentences name the courier, with a phone, and
 * who took the parcel; they are kept as they come.
 */
import { clean, textFromHtml } from '../../core/transport/text.js';

/** A hub in 【】 or square brackets. */
const HUB = String.raw`\s*(?:【([^【】]{1,100})】|\[([^[\]]{1,100})\])\s*`;
/** The hub the page sets apart at the head of the sentence, once or twice. */
const HEAD = String.raw`^(?:${HUB.replaceAll('([', '(?:[')}){1,2}`;
/** Seven digits in a row are a phone, not a place. */
const PHONE = /\d(?:[\s().-]?\d){6}/u;

/** A place named in brackets, or nothing when it is empty or a phone. */
export function jAndTMxPlace(...named: (string | undefined)[]): string {
  const place = clean(named.find((name) => name !== undefined), 100);
  return place && !PHONE.test(place) ? place : '';
}

/** What the tracker sets apart at the head of a sentence, once or twice: the hub, or a phone it does not say the owner of. */
const HEADS = /^\s*(?:(?:【[^【】]{1,100}】|\[[^[\]]{1,100}\])\s*)+/u;
/** Who took the parcel, in brackets the tracker leaves empty when it has no name. */
const SIGNER = /(?:recibió el envío|Received by)\s*【([^【】]{1,100})】/iu;

/** What the tracker writes of who took the parcel when it has no name for them. */
const NO_SIGNER = /\s*(?:La persona que recibió el envío|Received by)\s*【\s*】\s*\.?/giu;
/** Whoever scanned a parcel into the warehouse, by number and name, and the number of the box it came in. */
const WAREHOUSE_SCAN = /\s*(?:el operador del escáner|el número de caja) es\s*【[^【】]*】\s*,/giu;

/** A scan's sentence as the tracker writes it, without what is set apart at its head, the warehouse's own scan data or a clause left empty. */
export function jAndTMxSentence(sentence: unknown): string {
  return textFromHtml(typeof sentence === 'string'
    ? sentence.replace(HEADS, '').replace(NO_SIGNER, '').replace(WAREHOUSE_SCAN, '').replace(/【\s*】/gu, '') : '', 500);
}

/** The name a delivery's sentence gives of who took the parcel, or nothing. */
export function jAndTMxSigner(sentence: unknown): string {
  return typeof sentence === 'string' ? clean(SIGNER.exec(sentence)?.[1], 100) : '';
}

// Each step: the tracker's sentence, whose groups are the hub and, for a departure, the next one; the words it is
// shown in; and those words read back.
const STEPS: readonly { sentence: RegExp; words: (hub: string, next: string) => string; shown: RegExp; step: 'arrival' | 'departure' }[] = [
  { step: 'arrival', sentence: new RegExp(`${HEAD}Tu envío ha llegado a${HUB}`, 'u'),
    words: (hub) => `Tu envío ha llegado a ${hub}`, shown: /^Tu envío ha llegado a (.+)$/u },
  { step: 'departure', sentence: new RegExp(`${HEAD}Tu envío ha salido de${HUB}con destino a${HUB}`, 'u'),
    words: (hub, next) => `Tu envío ha salido de ${hub} con destino a ${next}`, shown: /^Tu envío ha salido de (.+) con destino a (.+)$/u },
  { step: 'arrival', sentence: new RegExp(`${HEAD}Arrival${HUB}`, 'u'),
    words: (hub) => `Arrival: ${hub}`, shown: /^Arrival: (.+)$/u },
  { step: 'departure', sentence: new RegExp(`${HEAD}Departed${HUB}Shipped for${HUB}`, 'u'),
    words: (hub, next) => `Departed ${hub}, shipped for ${next}`, shown: /^Departed (.+), shipped for (.+)$/u },
  { step: 'arrival', sentence: new RegExp(`${HEAD}快件到达${HUB}`, 'u'),
    words: (hub) => `快件到达 ${hub}`, shown: /^快件到达 (.+)$/u },
  { step: 'departure', sentence: new RegExp(`${HEAD}快件离开${HUB}已发往${HUB}`, 'u'),
    words: (hub, next) => `快件离开 ${hub}，已发往 ${next}`, shown: /^快件离开 (.+)，已发往 (.+)$/u },
];

/** The words of a sentence that says the parcel reached a hub or left it for the next, or null for any other. */
export function jAndTMxHubSentence(sentence: unknown): string | null {
  if (typeof sentence !== 'string') return null;
  // The Spanish departures come with no-break spaces between their words, the arrivals with plain ones.
  const spaced = sentence.replace(/\s/gu, ' ');
  for (const { step, sentence: form, words } of STEPS) {
    const match = form.exec(spaced);
    if (!match) continue;
    const hub = jAndTMxPlace(match[1], match[2]);
    const next = step === 'departure' ? jAndTMxPlace(match[3], match[4]) : '';
    return hub && (next || step === 'arrival') ? words(hub, next) : null;
  }
  return null;
}

/** The step such words tell, alike in every language, or null for a scan described by its label. */
export function jAndTMxHubStep(description: string): string | null {
  for (const { step, shown } of STEPS) {
    const match = shown.exec(description);
    if (match) return [step, ...match.slice(1)].join('\n');
  }
  return null;
}
