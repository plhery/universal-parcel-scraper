# J&T Express Germany

J&T Express Germany runs its own delivery network, site and tracker. Tracked through the lookup its
tracking page makes, on the same J&T platform as `j-and-t-au`, whose
[shared module](../j-and-t-au/official.ts) makes the request and reads the reply.

## How it works

1. `direct`: one `POST https://official.jtexpress.eu/official/logisticsTracking/getDetailByWaybillNo`
   with the body `{"waybillNos":["{number}"],"langType":"EN"}` and the page's `langType`,
   `appId`, `timestamp`, `nonce`, `country` (`DE`), `key`, `sign` and `timezone` headers. It
   needs no cookie, account, postcode, CAPTCHA or browser. The JSON reply has one answer per
   waybill it knows, which names the waybill in `keyword` and lists its scans in `details`.
2. `retry`: the same lookup once more after a request that does not reach the site or times out.

With a postcode, and only while the parcel waits at a pickup point, two more signed requests to the
same service name it once the history is read. `verifyStationPostCode` with
`{"waybillNo":"{number}","postCode":"{postcode}"}` gives an `accessToken` for the recipient's postcode,
and `stationDetail` gives the point's name and address for that token. Any failure of theirs leaves the
history whole, without the point.

- The app id, key and signature are J&T Express Australia's; see its README. A refused
  signature or parameters are schema failures, not unknown waybills.
- An unknown waybill is HTTP 200 with code 1 and an empty `data`, which the page reports as
  having no results: not found. A found waybill without scans has no history.
- Recognition makes the same request.

## Notes

- A scan is a `scanTime`, a sentence and a type code (`trackCode`), with no place. The map in
  `statuses.json` stages the English sentences seen live; other sentences fall to the shared
  wording rules. The van's loading, once for each delivery run, is out for delivery.
- "Returns have begun" turns the parcel back to its sender. It and the movements and rounds after
  it are the return under way; "The shipment has been returned" is the parcel back.
- The delivered scan names the delivery type in `【】`, such as Left with neighbor, and ends with
  the customer service line. The scan keeps what it says in brackets, without them; the customer
  service line goes. Who a sentence says signed for the parcel is `signed_by`; any other delivery
  type is the `delivery_note`, in German for a reader of German.
- The tracker words its sentences in German, French, Spanish, Italian or Chinese when `langType`
  names one. The adapter asks in English, which the map reads, and words each scan for a reader of
  those languages with the tracker's own sentence from `language.ts`; at one time, a scan worded in
  one language takes over the row stored in another (`identity.ts`). Only the German delivered
  sentence names the delivery type: the others say the recipient took the parcel, so a delivery
  with a type keeps its English for their readers. The Spanish one keeps its first words, without
  the region before them or the person who took the parcel.
- The reply writes `scanTime` in the zone the request names in `timezone`. The adapter names
  `GMT+0000`, so each scan time is an instant in UTC.
- J&T counts wrong postcodes (`remainTimes`) and locks the waybill after a few
  (`lockRemainSeconds`), for the reader on its page too. `PostcodePoints` keeps refused postcodes, locks and
  the point in memory: a wrong postcode is asked once for a waybill, a locked waybill is left alone
  until the lock ends, and polling does not ask for a point again. A wrong postcode is told with
  `dpd_postcode_verified: false`.
- The same reply gives the point's hours (`pickup_hours`), read as the page's code reads them:
  `businessDate` lists the weekdays from Monday (1) that `businessTime` is for, `satBusinessTime` and
  `sunBusinessTime` are the weekend's. A day without hours is unknown, and so is one whose text isn't
  spans such as `09:00-18:00`.
- The page's neighbour lookup, which shows who took a parcel, is not called.

## Limitations

- No place, ETA or weight.
- No pickup point without the recipient's postcode. The two replies that name it are read as the
  page's code reads them: no public waybill waiting at a point has its postcode posted.
- A history longer than 100 scans keeps the newest 100.

## Numbers

Its waybills are `JTDE` and twelve digits, `JT` and the country code, the layout of J&T's
Australian waybills. Its tracker answers for them and no other carrier's rule takes the shape,
so `j-and-t-de-1` has high confidence. The last digit of a number whose third and fourth digits
are 0 is a check digit: 5 minus a weighted sum of six of the digits, mod 11, with 10 written
as 5. J&T does not publish it and the weights fit the numbers its tracker answers, so the
`j-and-t-de` checksum reads only that series; `j-and-t-de-other-series` keeps any other number
unchecked.

No carrier issues `JTDE` and thirteen digits. One whose third to fifth digits are 0 is such a
waybill with a zero of that run typed twice: when one zero fewer holds the check digit, the
number is read so (`normalizeTrackingNumber`), and J&T's tracker knows it that way.

Readers also type a waybill without the start of its letters: the twelve digits alone, or behind `DE` or
`E`. Twelve digits are many carriers' shape, so `j-and-t-de-digits` suggests J&T only when the third and
fourth are 0 and the check digit holds, and recognition asks its tracker, outside Germany after the
others. The adapter puts `JTDE` back before it asks, and names the whole waybill as the parcel's number.

## Links

The [tracker](https://www.jtexpress.de/tracking) looks a parcel up when the number is in its `q`
parameter. Such a link names J&T Express Germany only for one of its own numbers, `JTDE…`;
another number in it is left to detection.

## Testing

`npm run test:carriers:live -- carriers/j-and-t-de`, with `J_AND_T_DE_TRACKING_NUMBER` and
optionally `J_AND_T_DE_UNKNOWN_NUMBER` set outside the repository. `J_AND_T_DE_POSTCODE`, the
recipient's own since wrong ones count towards a lock, checks the pickup point of a waiting parcel.
