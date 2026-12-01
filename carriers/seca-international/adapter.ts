import { parcelPerfect, parcelPerfectHistory } from '../bigfoot-express/parcelPerfect.js';
import { stageOf } from './status.js';

// The tracker sends what is typed, upper-cased, without a mask, and no public waybill shows the shape.
// No recognition: no detection rule offers SECA International for a number, so preflight never asks it.
export const adapter = parcelPerfect('seca-international', 'https://secainternational.pperfect.com', /^[A-Z\d]{5,20}$/, parcelPerfectHistory('seca-international', stageOf));
