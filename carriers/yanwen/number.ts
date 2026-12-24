import { md5 } from '../../core/catalog/md5.js';

// This constant is shipped in the public browser script; it is part of the
// anonymous form protocol, not a customer or account credential.
const PUBLIC_FORM_SALT = '00#78a13&ba6c;73LOL';

/** The tracker's page of one parcel, signed as its own form signs it: without the signature it shows nothing. */
export const yanwenTrackingUrl = (number: string): string =>
  `https://track.yw56.com.cn/en/querydel?${new URLSearchParams({ nums: number, cyp: md5(number + PUBLIC_FORM_SALT) })}`;
