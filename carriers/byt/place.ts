import { usStateTimeZone } from '../../core/time/index.js';

// What the warehouse rows give for a place.
const NO_PLACE = /^the carrier$/i;
// USPS's place as BYT relays it, with the offset of the scan's wall clock: "TOWN;ST;00000;-05:00", the town and the
// postcode at times left empty. What stands for the state is not always one: "NA" on the acceptance in China.
export const OFFSET_PLACE = /^;?(?:([^;]{1,80});)?([A-Z]{2});([^;]{0,12});([+-]\d{2}:\d{2})$/;
// China Post's steps as BYT relays them, Chinese and English alike, give the step's own label as the place: alone
// ("目的地转运"), with the office's town in 【】 ("离开收寄机构【上海】"), or before the airport's code ("航班起飞,启运,PVG").
const STEP_LABEL = /^(?:目的地转运|目的国清关完成|到达目的地机场|出口清关完成|等待出口清关|(?:到达|达到|离开)处理中心|离开收寄机构|航班起飞|启运)(?:【([^【】]{1,40})】)?$/u;

/** A place without the step labels it holds: the town in 【】 or the airport's code, if any, is the place. */
function withoutStepLabels(place: string): string {
  const pieces = place.split(',').map((piece) => piece.trim());
  const kept = pieces.map((piece) => {
    const label = STEP_LABEL.exec(piece);
    return label ? label[1]?.trim() ?? '' : piece;
  });
  return kept.some((piece, at) => piece !== pieces[at]) ? kept.filter(Boolean).join(', ') : place;
}

/**
 * A row's place without the warehouse's placeholder or China Post's step labels. USPS's place written with its offset reads as its town, its state
 * and the US, or as its town alone where the state's code is not one.
 */
export function bytPlace(location: string): string {
  const place = location.trim();
  if (NO_PLACE.test(place)) return '';
  const unlabelled = withoutStepLabels(place);
  if (unlabelled !== place) return unlabelled;
  const written = OFFSET_PLACE.exec(place);
  if (!written) return location;
  const state = usStateTimeZone(written[2]) ? written[2] : undefined;
  return [written[1]?.trim(), ...(state ? [state, 'US'] : [])].filter(Boolean).join(', ');
}
