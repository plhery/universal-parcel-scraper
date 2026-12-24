/**
 * Ghapex Courier's tracker. The tracking page at ghapex.com/public-tracking asks
 * `stagingprime.ghapex.com/api/ghp/track/<reference>` and shows the reply's `data`: the order's `reference`, its
 * `status` and `logs`, each an `event` text, the staff member who wrote it (`user`) and its time (`date_created`, in
 * seconds). An unknown reference gets HTTP 404 with the code `not_found`. The record also names the sender and the
 * receiver, with the receiver's place and phone. The phone and the staff names are never read.
 */
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { ghapexStage } from './status.js';

export const PROVIDER = 'ghapex';
export const GHAPEX_MAX_BYTES = 512 * 1024;
const MAX_LOGS = 300;
// The page takes any reference; no public one shows a layout, so letters, digits and hyphens.
const NUMBER = /^[A-Za-z0-9][A-Za-z0-9-]{3,39}$/;

/** A reference as the page sends it first: without spaces, its letter case kept, since the tracker compares it. */
export function normalizeGhapexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Ghapex references are 4 to 40 letters, digits and hyphens');
  return number;
}

/**
 * The spellings the page asks in turn until one is found: the reference as typed and without hyphens, each as
 * typed, in upper case and in lower case. The page then tries every letter case of the shortest; the adapter does not.
 */
export function ghapexSpellings(number: string): string[] {
  const bases = [number, number.replace(/-/g, '')].filter((base) => base.length >= 4);
  return [...new Set(bases.flatMap((base) => [base, base.toUpperCase(), base.toLowerCase()]))];
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const comparable = (value: string) => value.toUpperCase().replace(/[\s-]+/g, '');

/** A Firestore time, `{ _seconds, _nanoseconds }`, as the page reads its seconds. */
function instantOf(value: unknown): string {
  const seconds = isRecord(value) ? value._seconds : undefined;
  if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds < Date.UTC(2015, 0, 1) / 1000) return invalid('Ghapex returned an invalid time');
  return new Date(seconds * 1000).toISOString();
}

/** The page's answer for an unknown reference: HTTP 404 with the code `not_found`. */
export function isGhapexNotFound(status: number, body: string): boolean {
  if (status !== 404) return false;
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && reply.code === 'not_found';
  } catch {
    return false;
  }
}

/** The order of one reference, its logs newest first. */
export function parseGhapexReply(body: string, raw: string): CarrierResult {
  const number = normalizeGhapexNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'Ghapex returned a reply that is not JSON', { cause: error });
  }
  if (!isRecord(reply)) return invalid('Ghapex returned an invalid reply');
  // The page reads `data` when the reply has it, and the reply itself otherwise.
  const record = 'data' in reply ? reply.data : reply;
  if (!isRecord(record) || Object.keys(record).length === 0) throw new IndeterminateError(PROVIDER, 'Ghapex answered without an order');
  if (comparable(text(record.reference, 80)) !== comparable(number)) throw new IndeterminateError(PROVIDER, 'Ghapex answered for another reference');

  const logs = record.logs ?? [];
  if (!Array.isArray(logs) || logs.length > MAX_LOGS) return invalid('Ghapex returned an invalid list of logs');
  const events: CarrierEvent[] = [];
  for (const log of logs as unknown[]) {
    if (!isRecord(log)) return invalid('Ghapex returned an invalid log');
    const description = text(log.event, 300);
    if (!description) continue;
    events.push({ time: instantOf(log.date_created), description });
  }
  // Newest first; the reply's order, oldest first, breaks ties.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((a, b) => (a.event.time! < b.event.time! ? 1 : a.event.time! > b.event.time! ? -1 : b.index - a.index))
    .map(({ event }) => event);

  const status = text(record.status, 80);
  const stage = status ? ghapexStage(status) : undefined;
  const latest = ordered[0];
  const sender = text(record.sender_name, 120);
  const receiver = text(record.receiver_name, 120);
  const place = text(record.receiver_location, 200);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' as const } : {}),
    ...(status ? { provider_code: status.toLowerCase() } : {}),
    last_status_text: status || latest?.description || '',
    last_update: latest?.time ?? null,
    expected_delivery: null,
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(place ? { receiver_address: place } : {}),
    ...(ordered.length ? {} : { summary_only: true }),
    events: ordered,
  };
}
