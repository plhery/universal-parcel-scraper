# J&T Express Colombia

J&T Express Colombia is J&T Express's parcel network in Colombia, with its own site and tracker. Tracked through the
lookup its tracking page makes, with the last four digits of the recipient's or sender's phone the page asks for.
[Its module](official.ts) also reads [J&T Express Peru](../j-and-t-pe/README.md), whose page asks the same host.

## How it works

1. `direct`: one `GET https://official.jtexpress.co/official/logisticsTracking/v3/getDetailByWaybillNo` with `waybillNo`,
   `langType` and the phone digits in `phoneVerify`, and the page's `langType`, `appId`, `timestamp`, `nonce`, `country`
   (`CO`), `key`, `sign` and `timezone` headers. It needs no cookie, account, CAPTCHA or browser.
2. `retry`: the same lookup once more after a request that does not reach the site or times out.

- The request is signed as J&T Express Australia's, by the [shared module](../j-and-t-au/official.ts), over an empty body
  and with a key of this host's own.
- The digits come from the optional `phoneDigits` input. Without four digits the adapter makes no request and asks for
  them, so other enabled sources are asked. They stay out of error messages and never reach a universal provider.
- Code 1350200270 is a number the network's waybills do not take, and is not found.
- Codes 135020020 for an unknown waybill and 1350200268 for wrong digits are J&T Express Mexico's, on the same platform.
  A refused signature or parameters are schema failures, and any other refusal is inconclusive.
- Any waybill the reply names must be the one asked. A 404 or a redirect is a moved route, and a page in place of JSON is
  a challenge.

## Notes

- The adapter is written from the tracking page's script. The request, its signature, the layout check and the refusal of
  missing digits are seen on the site. A found parcel's reply is read by the fields the page shows, `scanTime` and
  `customerTracking`, beside the label J&T Express Mexico's reply gives in `status`.
- The adapter asks in Spanish, the page's first language, so a parcel's scans stay in one wording.
- `statuses.json` holds the labels of J&T Express Mexico and the Spanish sentences of J&T Express Germany. A sentence that
  names a hub, the courier or who took the parcel is staged by its fixed words (`status.ts`), and any other by the shared
  wording rules.
- The place set apart at the head of a sentence is the scan's location, and the customer service line at its end is left
  out. Who took the parcel is `signed_by`; the round's sentence names the courier, with their phone.
- The tracker writes `scanTime` in the zone the request's `timezone` names. The adapter names `GMT+0000`, so each scan
  time is an instant in UTC.

## Limitations

- No ETA or weight.
- A lookup needs the phone digits.
- A history longer than 100 scans keeps the newest 100.

## Numbers

Its waybills are `JTC` and twelve digits: the lookup checks the layout before the digits, and refuses the waybills of
J&T's other networks. 360Lion's parcels to Colombia carry them for the last mile, so detection lists 360Lion as an origin.

## Links

The tracking page opens the number in its `q` parameter, then asks for the phone digits.

## Testing

`npm run test:carriers:live -- carriers/j-and-t-co`, with `J_AND_T_CO_TRACKING_NUMBER` and `J_AND_T_CO_PHONE_DIGITS` set
outside the repository.
