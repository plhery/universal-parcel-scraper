# J&T Express Mexico

J&T Express Mexico runs its own network, site and tracker, apart from the Southeast Asian J&T
operations in `j-and-t`. Tracked through the lookup its tracking page makes, with the last four
digits of the recipient's or sender's phone the tracker asks for.

## How it works

1. `direct`: one
   `GET https://official.jtjms-mx.com/official/logisticsTracking/v3/getDetailByWaybillNo` with
   `waybillNo`, `langType` and the phone digits in `phoneVerify`, and the page's `langType`,
   `timezone` and empty `token` headers. It needs no cookie, key or browser. The JSON reply
   lists the waybill's scans in `data.details`, newest first.
2. `retry`: the same lookup once more after a request that does not reach the site or times out,
   or a second after the lookup's plain-text refusal, which turns away a single request: the same
   waybill answers on the next lookup.

- The digits come from the optional `phoneDigits` input, which the catalog offers for this
  carrier. Without four digits the adapter asks for them (`input_required`) before any request,
  so a lookup without them goes to universal providers.
- Code 1350200268 refuses the digits. It is `input_required` with the reason
  `phone_digits_mismatch`, and universal providers answer instead.
- An unknown waybill is HTTP 200 with code 135020020, which the page reports as not found. A
  waybill it lists without scans is a label not collected yet, with no history. Codes 999001010 and 999001030 refuse the request's
  parameters and are schema failures. A 404 or a redirect is a moved route. A page in place
  of JSON is a challenge, and so is the lookup's plain-text "Blocked by …", which it has sent
  with HTTP 200 now and then beside answered lookups, when the retry meets it too.
- Any waybill the reply names must be the one asked.
- The digits are a credential. They stay out of error messages and request diagnostics, and
  never reach a universal provider.

## Notes

- The reply's language follows the reader's: Spanish, English or Chinese, Spanish otherwise. A
  parcel read in two languages gets each scan in both, so a scan in one takes over the row stored
  in the other at the same instant and place when its label translates the stored one and both
  tell the same move.
- A scan's description is the label the page lists it under, then its sentence in brackets, which
  can name the courier, their phone or who took the parcel. The clause about who took it goes when
  it names no one, and so do the scanner's operator and the box a warehouse's sentence names. An arrival at a hub and the departure
  from it share one label and can be minutes apart, so these two are told by their sentence
  alone, with the hubs it names and the label as the scan's code (`wording.ts`).
- The label alone gives the stage: `statuses.json` maps the labels seen in replies; the shared
  wording rules stage any other.
- A scan's location is the place set apart in brackets at the head of its sentence. A phone there
  is left out, as the sentence does not say whose it is.
- Who took the parcel, as a delivery's sentence names them, is `signed_by`, the courier the round's
  sentence names, with their phone, is `courier_name` and `courier_phone`, and the reply's
  `receiverCityName` is the `receiver_address`. The sender's town is not read.
- The tracker writes each `scanTime` in the zone the request's `timezone` header names. The
  adapter asks for Mexico City's `GMT-0600` and reads every scan as an instant at `-06:00`.

## Limitations

- No ETA or weight.
- A lookup needs the phone digits; without them the history comes from universal providers.
- A scan in a zone other than Mexico City's has its instant at `-06:00`.
- A history longer than 100 scans keeps the newest 100.

## Numbers

J&T Express Mexico's tracker help says a waybill is `JMX` followed by twelve digits, the tracker
checks that shape, and archived lookups show it. `j-and-t-mx-1` claims it.
360Lion's and Cainiao's trackers follow such waybills on the parcels they bring from China, so
detection lists 360Lion and AliExpress as origins beside J&T.

## Links

The tracker at `www.jtexpress.mx/trajectoryQuery` reads the waybill from `waybillNo`, as
archived lookups show. It asks for the phone digits before it shows the history.

## Testing

`npm run test:carriers:live -- carriers/j-and-t-mx`, with `J_AND_T_MX_TRACKING_NUMBER` and
`J_AND_T_MX_PHONE_DIGITS` set outside the repository.
