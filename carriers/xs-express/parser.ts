import type { CarrierResult } from '../../core/result/index.js';
import { countryCode } from '../../core/time/index.js';
import { escapeRegExp } from '../../core/transport/index.js';
import { isHualeiSwiftxRow } from '../gzyl/gofo-rows.js';
import { parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { withoutEventKind } from '../gzyl/text.js';
import { kunExpressClock } from '../kun-express/parser.js';
import { xsExpressStage } from './status.js';

export const PROVIDER = 'Xinshu Logistics';
export const XS_EXPRESS_ORIGIN = 'http://tms.xs-exp.com:8082';

// A country's name ahead of the line's own wording: "China,Departed from sorting center".
const COUNTRY_LEAD = /^([^,，]+)[,，]\s*(\S[\s\S]*)$/u;

// Words that say nothing without the place after them.
const LEADS_TO_PLACE = /\s(?:at|in|from|to)$/i;

/**
 * The line's own rows lead with their country's name, which goes: the row's place names the town.
 * The partner's sorting centre, which its sentence needs, stays in the wording too: "Parcel received at … Sorting Centre."
 * The rows copied from USPS end with their place in full, the town, state and ZIP code, where the
 * place field can hold the town alone: the wording ends where the place starts, and that whole
 * place is the row's, its ZIP code a part of its own. The line to Europe's partner
 * writes most of its rows twice, once after its kind of event ("InTransit, "), which goes, so that
 * the two are one row (`withoutEventKind`).
 */
export function splitXsExpressRow(content: string, location: string): { content: string; location: string } {
  const text = withoutEventKind(content);
  const lead = COUNTRY_LEAD.exec(text);
  if (lead && countryCode(lead[1]!)) return { content: lead[2]!, location };
  const place = location.trim();
  const tail = place ? new RegExp(`^([\\s\\S]*\\S)\\s+(${escapeRegExp(place)}(?:\\s[\\s\\S]*)?)$`, 'iu').exec(text) : null;
  return tail ? { content: LEADS_TO_PLACE.test(tail[1]!) ? text : tail[1]!, location: tail[2]! } : { content: text, location };
}

// SwiftX's label, on the clock Benben's tenant shows it on too: seconds after the record of the order's data.
const LABEL = /^shipping label created$/i;

/**
 * The clock of a row among the record's others: Kun Express's reading, but for the parcels SwiftX delivers. Its scans at
 * its hubs come to the second on the hub's wall clock, which the platform writes minutes later: on Beijing's, thirteen hours.
 */
function xsExpressClock(row: HualeiRow, rows: readonly HualeiRow[]): ReturnType<NonNullable<HualeiTenant['clock']>> {
  const split = (other: HualeiRow): HualeiRow => ({ ...other, ...splitXsExpressRow(other.content, other.location) });
  const own = split(row);
  if (LABEL.test(own.content)) return { offset: '-07:00' };
  return isHualeiSwiftxRow(own, rows.map(split)) ? 'wall' : kunExpressClock(row);
}

/**
 * Xinshu Logistics's (新树物流, XS Express) tenant of the Hualei platform. Its own numbers are XSECN,
 * digits and YQ; on its US line USPS's number takes the record's tracking number, without a channel
 * name. The tracker copies USPS's scans the way Kun Express's does: to the minute on the facility's
 * clock, while the line's own rows come to the second on the platform's Beijing clock and SwiftX's
 * to the second on its hub's (`xsExpressClock`). The tenant
 * serves no tracking page any more (`trackIndex.htm` answers 404), so the interface's no-row answer
 * is the not-found, for an order without scans too. A record can be a script, every row written in one
 * second with the delivery among them, which shows no scan (`scriptedRecord`).
 */
export const XS_EXPRESS: HualeiTenant = {
  carrier: 'xs-express', provider: PROVIDER, origin: XS_EXPRESS_ORIGIN, stage: xsExpressStage,
  split: splitXsExpressRow, clock: xsExpressClock, ownNumber: /^XSECN\d+YQ$/, unlabelledPartners: ['usps'], trackOnly: true,
  scriptedRecord: true,
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseXsExpressTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, XS_EXPRESS, readAt);
