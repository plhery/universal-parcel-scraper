/**
 * Typed access to the merged carrier catalog.
 *
 * What it is: the generated `x-carriers` data read through the catalog types,
 * plus the lookups the server and the detection engine need (definition,
 * timezone, adapter, active input requirements, automatic-carrier sets).
 * What it is not: no provider I/O, no HTTP, no application code. Everything
 * here is a pure function of the generated catalog.
 */
import { CARRIER_CATALOG, type CarrierId } from '#catalog';
import type { CarrierCatalogRequirement, CarrierDefinition, CarrierRequirementRule } from './types.js';

export const CARRIER_DEFINITIONS = CARRIER_CATALOG as unknown as Record<
  CarrierId,
  CarrierDefinition
>;

export function carrierDefinition(carrierId: string): CarrierDefinition {
  const definition = CARRIER_DEFINITIONS[carrierId as CarrierId];
  if (!definition) throw new RangeError(`Unknown carrier ${carrierId}`);
  return definition;
}

export function carrierTimezone(carrierId: string): string {
  return carrierDefinition(carrierId).timezone ?? 'UTC';
}

export function carrierAdapter(carrierId: string): string | null {
  return carrierDefinition(carrierId).tracking.adapter;
}

const anchoredRequirementPatterns = new WeakMap<CarrierRequirementRule, RegExp>();

/** A requirement's `whenTrackingNumber`, anchored and compiled once per requirement. */
function anchoredRequirementPattern(requirement: CarrierRequirementRule, source: string): RegExp {
  let pattern = anchoredRequirementPatterns.get(requirement);
  if (!pattern) {
    pattern = new RegExp(`^(?:${source})$`);
    anchoredRequirementPatterns.set(requirement, pattern);
  }
  return pattern;
}

/**
 * The requirements that apply to one number. The pattern is anchored here,
 * unlike the unanchored UI filter in `carrierRequirements`.
 */
export function activeRequirements(
  carrierId: string,
  trackingNumber: string,
): CarrierRequirementRule[] {
  return (carrierDefinition(carrierId).tracking.requirements ?? []).filter(
    (requirement) => !requirement.whenTrackingNumber
      || anchoredRequirementPattern(requirement, requirement.whenTrackingNumber).test(trackingNumber),
  );
}

/**
 * The input that makes the carrier name the place where this parcel waits (`tracking.pickupInput`), for a form to ask
 * for once the parcel waits and its place is not known. The requirements say nothing of it: no parcel needs it before.
 */
export function pickupRequirement(carrierId: string, trackingNumber: string): CarrierCatalogRequirement | undefined {
  const input = carrierDefinition(carrierId).tracking.pickupInput;
  return input && (!input.whenTrackingNumber || anchoredRequirementPattern(input, input.whenTrackingNumber).test(trackingNumber)) ? input : undefined;
}

/**
 * The inputs a lookup cannot run without. An optional one only adds detail, and so does one the form
 * asks for though the carrier answers without it (`showsMore`).
 */
export function requiredRequirements(
  carrierId: string,
  trackingNumber: string,
): CarrierRequirementRule[] {
  return activeRequirements(carrierId, trackingNumber).filter((requirement) => requirement.optional !== true && requirement.showsMore !== true);
}

/** Whether the catalog has the carrier and looks its parcels up by itself: one of `AUTOMATIC_CARRIER_IDS`. */
export function isAutomaticCarrier(carrierId: string): boolean {
  return Object.hasOwn(CARRIER_DEFINITIONS, carrierId)
    && CARRIER_DEFINITIONS[carrierId as CarrierId].tracking.mode === 'automatic';
}

// The two tables below are for consumers: a browser bundle that reads neither leaves out the walk over every carrier.
export const AUTOMATIC_CARRIER_IDS: Set<string> = /* @__PURE__ */ (() =>
  new Set(Object.keys(CARRIER_DEFINITIONS).filter(isAutomaticCarrier)))();

export const CARRIER_NAMES: Map<string, string> = /* @__PURE__ */ (() =>
  new Map(Object.entries(CARRIER_DEFINITIONS)
    .filter(([carrierId]) => isAutomaticCarrier(carrierId))
    .map(([carrierId, definition]) => [
      carrierId,
      definition.tracking.upstreamName ?? definition.displayName,
    ])))();
