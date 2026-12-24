# J&T Express Egypt

J&T Express Egypt is J&T Express's parcel network in Egypt, run by J&T Express Egypt LLC, with its own site and tracker.
J&T Express Middle East, with `JTE` numbers, is a separate entry. Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `POST https://official.jtjms-eg.com/official/logisticsTracking/v2/getDetailByWaybillNo` with the
   body `{"waybillNo":["{number}"],"langType":"EN","last4Num":"{digits}"}` and the page's `language` and `timezone`
   headers. It needs no cookie, token, key or browser.
2. `retry`: the same lookup once more after a request that does not reach the site or times out.

- The tracker shows a parcel only with the last four digits of the recipient's or sender's phone. Without them the
  adapter makes no request and reports `phoneDigits` as missing, so other enabled sources are asked.
- An unknown waybill is HTTP 200 with code 135020020, which the page reports as not found; it reads any other refusal
  as wrong digits. The adapter reports wrong digits for code 1350200268, J&T Express Mexico's for them on the same
  platform, and any other refusal as inconclusive.
- The answer's `keyword` must be the waybill asked, as must any waybill a scan names.
- A 404 or a redirect is a moved route, and a page in place of JSON is a challenge.

## Notes

- The adapter is written from the tracking page's script. The script's requests, the unknown waybill's reply and the
  refusal of missing digits are seen on the site; a found parcel's reply is read as J&T Express Middle East's, whose
  tracker answers the same lookup, and [its parser](../j-and-t-middle-east/parser.ts) reads both.
- The labels are those the trackers for the Middle East and Mexico use in English. Another label falls to the
  shared wording rules.
- The tracker gives each `scanTime` in the zone the request's `timezone` names, without an offset. The adapter asks for
  Egypt's offset of the day, as a browser there does, and shows each scan in Egypt's time, summer time included.
- `GET /official/waybillOrder/getDetailByNo` on the same host has the sender's and recipient's names, addresses and
  towns. The adapter makes no second request.

## Limitations

- No estimate but the slot a failed delivery is put off to, and no weight.
- A label neither the map nor the wording rules know has no stage.
- A history longer than 100 scans keeps the newest 100.

## Numbers

Its waybills are `JEG` and twelve digits, the only layout its tracking page takes, which `j-and-t-eg-1` claims. The
pieces of a multi-piece shipment have seventeen-character numbers ending in a three-digit piece number; no rule takes
them, since customers get the master waybill.

## Links

The tracking page opens numbers from its `waybillNo` parameter, then asks for the phone digits.

## Testing

`npm run test:carriers:live -- carriers/j-and-t-eg`, with `J_AND_T_EG_TRACKING_NUMBER` and `J_AND_T_EG_PHONE_DIGITS` set
outside the repository. The unknown waybill needs neither.
