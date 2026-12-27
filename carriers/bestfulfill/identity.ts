import { translatedScanPolicy } from '../../core/status/english.js';
import { bestfulfillEnglish } from './status.js';

// A row stored in the feed's Chinese, before its wording had an English, is
// taken over by the English row at the same instant and place.
export const sameInstantIdentityPolicy = translatedScanPolicy('bestfulfill', bestfulfillEnglish);
