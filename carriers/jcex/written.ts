import { normalizeStatusWording } from '../../core/status/statusMap.js';

/** What a row lists: its wall clock, `YYYY-MM-DDTHH:mm:ss`, and its words. */
interface Listed {
  readonly local: string;
  readonly description: string;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// JCEX writes these rows on the digits it lists, whatever offset it puts beside them.
const digits = (row: Listed): number => Date.parse(`${row.local}Z`);
const byClock = <T extends Listed>(rows: readonly T[]): T[] => [...rows].sort((a, b) => digits(a) - digits(b));
// JCEX lists one step with and without a space after its comma or colon, which can be full-width.
const words = (wording: string): string => normalizeStatusWording(wording).replace(/ *[,，] */g, ', ').replace(/ *[:：] */g, ': ');

// What JCEX writes after a parcel leaves China Post's centre in Shenzhen, by how long after it: the post's office, the
// flight, its landing and the import clearance, for every parcel at the same minutes.
const OFFICE_DEPARTURE = /邮件离开处理中心【深圳市】$/;
const OFFICE_STEPS: readonly (readonly [after: number, step: RegExp])[] = [
  [6 * HOUR, /邮件已在【深圳国际直属跨境营业部】完成分拣/],
  [6 * HOUR + 12 * MINUTE, /邮件离开【深圳国际直属跨境营业部】/],
  [78 * HOUR, /^航班起飞/],
  [145 * HOUR, /^航班抵达目的国/],
  [169 * HOUR, /^清关中/],
  [181 * HOUR, /^清关完成/],
];
const OFFICE_ROWS = 2;

/** The steps written from the departure from Shenzhen's centre: two or more, each in its words and at its minute. */
function officeSteps<T extends Listed>(rows: readonly T[]): T[] {
  return rows.filter((row) => OFFICE_DEPARTURE.test(row.description)).flatMap((departure) => {
    const steps = OFFICE_STEPS.flatMap(([after, step]) => rows.filter((row) => digits(row) - digits(departure) === after && step.test(row.description)));
    return new Set(steps.map(digits)).size >= OFFICE_ROWS ? steps : [];
  });
}

/** The steps of the route template XYL-Ships writes its orders from (`carriers/xyl-ships/status.ts`) that no scan is listed in. */
export const TEMPLATE_STEPS = [
  'Arriving at the local sorting warehouse', 'Package is being transferred locally', 'Transfer again, send to the transportation partner department',
  'Arrival at transportation partner department, waiting for processing', 'Leaving transportation partner department, sent to the transit hub',
  'Arriving at the transit hub, waiting for distribution', 'Leave the transit hub, transport to the destination city', 'Parcel currently being delivered',
] as const;
/** Two more of its steps, which are rows of the template only beside one of those. */
export const TEMPLATE_LAST_STEPS = [
  'Arriving at the destination city, about to distribute to the post office',
  'The courier has received this parcel for delivery and will set a delivery time shortly',
] as const;
const TEMPLATE = new Set(TEMPLATE_STEPS.map(words));
const WHOLE_TEMPLATE = new Set([...TEMPLATE_STEPS, ...TEMPLATE_LAST_STEPS].map(words));

function templateSteps<T extends Listed>(rows: readonly T[]): T[] {
  return rows.some((row) => TEMPLATE.has(words(row.description))) ? rows.filter((row) => WHOLE_TEMPLATE.has(words(row.description))) : [];
}

// The other sequence JCEX lists, from the first facility to the delivery. Its words alone prove nothing.
const ARRIVING = words('Parcel currently being arrived');
const DELIVERED = words('Delivered');
const SEQUENCE = new Set([...[
  'We Have Your Package: Arrived at Facility', 'Processing at Facility', 'Departed from Facility', 'Arrived Regional Origin Facility',
  'In Transit to Next Facility', 'Arrived Regional Destination Facility', 'Leaving transportation partner department',
  'The courier has received this parcel', ...TEMPLATE_LAST_STEPS,
].map(words), ARRIVING]);
const SEQUENCE_STEPS = 8;
const PACE = 90 * MINUTE;
const PACE_MARGIN = 2 * MINUTE;
const PACED_GAPS = 6;

/**
 * That sequence where its clocks prove it written: eight or more of its steps with no other row between them, and
 * either a delivery a whole number of hours after the arrival, to a second other than :00, which is written with them, or
 * steps to the minute of which six or more follow the one before by an hour and a half, give or take two minutes. A
 * delivery after the latter is not on their pace and stays.
 */
function sequenceSteps<T extends Listed>(rows: readonly T[]): T[] {
  const sorted = byClock(rows);
  const steps = sorted.filter((row) => SEQUENCE.has(words(row.description)));
  if (new Set(steps.map((row) => words(row.description))).size < SEQUENCE_STEPS) return [];
  const arrival = steps.at(-1)!;
  const last = sorted.indexOf(arrival);
  if (last - sorted.indexOf(steps[0]!) >= steps.length) return [];
  const delivery = sorted[last + 1];
  if (delivery && words(arrival.description) === ARRIVING && words(delivery.description) === DELIVERED && !delivery.local.endsWith(':00')
    && digits(delivery) > digits(arrival) && (digits(delivery) - digits(arrival)) % HOUR === 0) return [...steps, delivery];
  const paced = steps.filter((row, index) => index > 0 && Math.abs(digits(row) - digits(steps[index - 1]!) - PACE) <= PACE_MARGIN);
  return paced.length >= PACED_GAPS && steps.every((row) => row.local.endsWith(':00')) ? steps : [];
}

const GRID_MINUTES = 24 * 60 / 5;
const GRID_CLOCKS = 6;
const GRID_HOURS = 3;

/**
 * The rows of a history written on a grid of a fifth of a day: each a whole number of 4 hours 48 minutes after the one
 * before, to the minute, six or more of them at three or more times of day, whatever their words.
 */
function gridRows<T extends Listed>(rows: readonly T[]): T[] {
  const minute = (row: T) => Math.floor(digits(row) / MINUTE);
  const runs: T[][] = [];
  for (const row of byClock(rows)) {
    const run = runs.at(-1);
    if (run && (minute(row) - minute(run.at(-1)!)) % GRID_MINUTES === 0) run.push(row);
    else runs.push([row]);
  }
  return runs.filter((run) => new Set(run.map(minute)).size >= GRID_CLOCKS && new Set(run.map((row) => row.local.slice(11, 16))).size >= GRID_HOURS).flat();
}

/** The rows JCEX writes by a formula, which are steps of a plan and no scans. Every rule but the template's asks the clocks. */
export function writtenRows<T extends Listed>(rows: readonly T[]): Set<T> {
  return new Set([...officeSteps(rows), ...templateSteps(rows), ...sequenceSteps(rows), ...gridRows(rows)]);
}
