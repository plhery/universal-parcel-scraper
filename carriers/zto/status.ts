import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// The website client's trace types: 已取件 and 已收件 (collected, received), 运输中 (in transit),
// 派件中 (out for delivery), 已代收 (held by a collection point for the recipient), 已签收 (signed for)
// and 异常通知 (exception notice). 已退回 (RETURNED) is a hub sending the parcel back, which the client's map
// draws on the move like a parcel in transit: the return under way, not its end. Redirections, address changes
// and terminations keep their wording.
const CODES = new Map<string, Stage>([['PACKED', 'accepted'], ['RECEIVED', 'accepted'], ['TRANSITING', 'in_transit'],
  ['DISPATCHING', 'out_for_delivery'], ['ARRIVED', 'ready_for_pickup'], ['SIGNED', 'delivered'],
  ['ABNORMAL', 'exception'], ['EXCEPTION', 'exception'], ['RETURNED', 'exception'], ['TERMINATED', 'exception']]);

// The English shown for a trace type's label in Chinese, which the client words more or less fully ("签收", "已签收").
const ENGLISH = new Map<string, string>([['PACKED', 'Collected'], ['RECEIVED', 'Received'], ['TRANSITING', 'In transit'],
  ['DISPATCHING', 'Out for delivery'], ['ARRIVED', 'Held at a collection point for the recipient'], ['SIGNED', 'Signed for'],
  ['ABNORMAL', 'Exception notice'], ['EXCEPTION', 'Exception notice'], ['RETURNED', 'Being returned to the sender'],
  ['TERMINATED', 'Delivery stopped']]);

/** The English shown for a trace's label in Chinese, by its type; undefined for other wording. */
export function ztoEnglish(code: string, wording: string): string | undefined {
  return /\p{Script=Han}/u.test(wording) ? ENGLISH.get(code) : undefined;
}

/**
 * A forwarder's row ZTO copies ahead of its own traces, without a type, a label or a site: the flight's departure and
 * landing, after the country in brackets, "[日本][…]干线航班起飞[…]".
 */
const FORWARDER_FLIGHT = /^(?:\[[^[\]]{1,20}\]){1,2}干线航班(?:起飞|落地)(?:\[[^[\]]{1,40}\])?$/u;

export function ztoStage(code: string, wording: string): ClassifiedWording | null {
  const stage = CODES.get(code) ?? (!code && FORWARDER_FLIGHT.test(wording) ? 'in_transit' : undefined);
  if (stage) return { stage, source: 'carrier_map' };
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code ? CODES.get(code) : FORWARDER_FLIGHT.test(wording) ? 'in_transit' : undefined, gaps: [],
};
