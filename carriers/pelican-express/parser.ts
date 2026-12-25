/**
 * Taiwan Pelican Express's guest detail page, `query2.e-can.com.tw/self_link/id_link.asp`, in Big5. It heads its
 * result with the shipper's order number and the sender and recipient, names masked, then lists a row per scan of
 * each piece: the piece (`宅配單號`, the waybill and a three-digit piece number), the cargo status (`貨物狀態`), its
 * explanation (`說明`, `-` when none), the date and time (`日期 / 時間`, `2024/03/14 16:42`) and the branch
 * (`作業站`). A number it holds no scans for, never issued or older than its two months of history, gets the
 * table's header alone.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { pelicanStage, statusMap } from './status.js';

export const PROVIDER = 'Taiwan Pelican Express';
export const PELICAN_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The page's marks: its result heading and the scan table's header.
const RESULT = /查詢結果/;
const HEADER = /宅配單號[\s\S]{0,400}?貨物狀態[\s\S]{0,400}?日期\s*\/\s*時間[\s\S]{0,400}?作業站/;
const CHALLENGE = /captcha|cloudflare|access denied|request rejected|驗證碼/i;
// The heading's sender and recipient, masked as "王*"; a waybill it holds nothing for shows the star alone.
const SENDER = /寄件人\s*[：:]([^<]{0,80})</;
const RECIPIENT = /收件人\s*[：:]([^<]{0,80})</;
const ROW = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
const CELL = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
const PIECE = /^(\d{12})-?(\d{3})$/;
const CLOCK = /^(\d{4})\/(\d{1,2})\/(\d{1,2})\s*(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** A Pelican waybill: its first twelve digits, which the tracker asks for, from the waybill or a piece's fifteen. */
export function normalizePelicanNumber(raw: string): string {
  const digits = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '';
  if (!/^\d{12}(?:\d{3})?$/.test(digits)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are twelve digits`);
  return digits.slice(0, 12);
}

/** A scan's wall clock, `2024/03/14 16:42`, checked as a real date and time. */
function wallClock(value: string): string | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${match[6] ?? '00'}`;
}

/** A name the page's heading gives, null for a blank or the star alone. */
function headed(html: string, row: RegExp): string | null {
  const name = textFromHtml(row.exec(html)?.[1] ?? '', 80);
  return /\p{L}/u.test(name) ? name : null;
}

/** The waybill's scans, newest first, staged by Pelican's status wording. */
export function parsePelicanPage(html: string, raw: string): CarrierResult {
  const number = normalizePelicanNumber(raw);
  const header = HEADER.exec(html);
  if (!RESULT.test(html) || !header) {
    if (CHALLENGE.test(html)) throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its scan table`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let rows = 0;
  for (const [, row] of html.slice(header.index).matchAll(ROW)) {
    const cells = [...row!.matchAll(CELL)].map(([, cell]) => textFromHtml(cell, 200));
    if (cells.length !== 5 || cells[0] === '宅配單號') continue;
    if (++rows > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many scans`);
    const [piece, status, note, when, branch] = cells as [string, string, string, string, string];
    const owner = PIECE.exec(piece.replace(/\s/g, ''));
    if (!owner) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill in its scans`);
    if (owner[1] !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
    if (!status) continue;
    const local = wallClock(when);
    if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const explanation = note && note !== '-' ? note : '';
    const description = explanation && explanation !== status ? `${status}: ${explanation}` : status;
    const key = JSON.stringify([local, status, explanation, branch]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = pelicanStage(status);
    events.push({ local_time: local, description, ...(branch && branch !== '-' ? { location: branch } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!rows) throw new NotFoundError(PROVIDER);
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the page lists them oldest first, so its order, reversed, breaks ties.
  events.reverse();
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const heading = html.slice(0, header.index);
  const sender = headed(heading, SENDER);
  const recipient = headed(heading, RECIPIENT);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    events,
  };
}
