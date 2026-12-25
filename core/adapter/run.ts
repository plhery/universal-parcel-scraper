/**
 * One registered adapter's lookup, and its answer as every lookup gives it: `trackCarrier()`,
 * `createTracker()`'s direct lookup and its delivery hand-off all run an adapter through here.
 */
import { withPartnerName } from '../catalog/partners.js';
import { withScannedPartner } from '../catalog/scannedPartner.js';
import { readAnsweredProblems } from '../result/answered.js';
import { readBookedDay } from '../result/booked.js';
import { normalizeCarrierResult, type CarrierResult } from '../result/index.js';
import { dueScans } from '../result/due.js';
import { readLateRegistrations } from '../result/registration.js';
import { withoutPlacelessCopies, withoutRepeatedScans } from '../result/repeats.js';
import { withoutSecondWordings } from '../result/twoWordings.js';
import { readRoundHours, readUspsRounds } from '../result/round.js';
import { readWaiting } from '../result/waiting.js';
import { withUspsLabels } from '../result/uspsSentence.js';
import { readNewestStage } from '../result/unstaged.js';
import { runSteps } from '../runner/index.js';
import { withReturnStates } from '../status/returnState.js';
import type { StepRecorder } from '../telemetry/index.js';
import { carrierHomeZone, dateLocalClocks } from '../../places/clocks.js';
import { readHomeDestination } from '../../places/homeDestination.js';
import { nameExchangeOffices, restoreLostLetters } from '../../places/index.js';
import { readPartnerPreAdvice } from '../../places/preAdvice.js';
import type { CarrierAdapter, KnownEstimate, TrackingInput } from './index.js';

export interface AdapterLookup {
  /** The carrier looked up: its clock dates local scans, and the step runner records under it. */
  carrier: string;
  input: TrackingInput;
  signal?: AbortSignal;
  /** The budget the adapter is given; without one it keeps its own. */
  budgetMs?: number;
  /** The step runner's budget, for an adapter that runs in it. */
  runnerBudgetMs: number;
  knownEstimate?: KnownEstimate;
  recorder?: StepRecorder;
}

/**
 * An adapter answer as it leaves the package: normalized, the partner named that its number alone or its own words in the scans name, scans copied from USPS worded as its labels,
 * scans the carrier plans held back until they are due, lost letters restored, local clocks dated, offices of exchange named by their town, repeats and USPS's reworded rounds and transit steps read once, the hours a courier's round names or the day it books in a scan's words as the expected delivery, late registrations
 * and an unstaged newest scan read as no step back, a USPS partner's rows written ahead of the
 * parcel read as its pre-advice, the scans of a return under way marked, a missed delivery whose address was corrected since read as on its way, and
 * the pickup point and last day a waiting parcel's scans name read where the answer has none, and the country of a
 * carrier that delivers in one only given as the destination where the answer names none.
 */
export function finishAdapterAnswer(carrier: string, result: unknown, plannedScans = false): CarrierResult {
  const answer = withScannedPartner(carrier, withPartnerName(carrier, withUspsLabels(normalizeCarrierResult(result))));
  return readHomeDestination(carrier, readWaiting(readAnsweredProblems(withReturnStates(readNewestStage(readPartnerPreAdvice(carrier, readLateRegistrations(withoutPlacelessCopies(withoutSecondWordings(withoutRepeatedScans(readBookedDay(readRoundHours(readUspsRounds(nameExchangeOffices(dateLocalClocks(carrier,
    restoreLostLetters(plannedScans ? dueScans(answer, carrier, Date.now(), carrierHomeZone(carrier, answer)) : answer), Date.now())))))))))))))));
}

/**
 * Runs `adapter` for `lookup` and finishes its answer. An adapter with several steps, or one that
 * records its own, runs them itself; another runs in the step runner, which records the lookup.
 * The adapter is given a context only when the lookup has a signal, a budget or an estimate.
 * Failures, a caller's cancellation included, are left to the caller to read.
 */
export async function runAdapter(adapter: CarrierAdapter, lookup: AdapterLookup): Promise<CarrierResult> {
  const { carrier, input, signal, budgetMs } = lookup;
  const known = lookup.knownEstimate ? { knownEstimate: lookup.knownEstimate } : {};
  const passed = Boolean(signal || budgetMs !== undefined || lookup.knownEstimate);
  const result = adapter.recordsSteps || adapter.steps.length > 1
    ? await adapter.track(input, ...(passed ? [{ signal, budgetMs, ...known }] as const : []))
    : await runSteps({ carrier, budgetMs: lookup.runnerBudgetMs, signal, recorder: lookup.recorder }, [{ id: adapter.steps[0] ?? 'direct',
      run: ({ signal: step, remainingMs }) => adapter.track(input, ...(passed
        ? [{ signal: step, budgetMs: budgetMs === undefined ? undefined : Math.min(budgetMs, remainingMs), ...known }] as const : [])) }]);
  return finishAdapterAnswer(carrier, result, adapter.plannedScans);
}
