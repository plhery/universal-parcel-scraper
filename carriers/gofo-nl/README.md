# GOFO Netherlands

Tracks the Dutch GOFO network, formerly CIRRO Parcel, through the official
anonymous JSON service. Other GOFO national services have separate carrier ids.

## How it works

One bounded `POST /nl/open-api/official/track/queryTrackV2` submits `numberList`
with the Dutch `lang` header, as the official
[tracking client](https://www.gofo.com/nl/tracking-results/) does. No token,
session or browser is needed. HTTP recognition uses the same identity checks.
The adapter shares the French and Italian regional client.

The whole requested identifier must match one record's national waybill or its
explicitly paired reference, with a Dutch destination. The
[customer support page](https://www.gofo.com/nl/contact-us/) says tracking
numbers start `CINL` or `GFNL`, followed by 13 or 14 digits.

A `GF` waybill of fourteen digits opens with the year and the day of the year and closes with
a check digit: the second, fourth, … twelfth digits are doubled, nine less above nine, and the
last brings the sum to a multiple of ten. GOFO does not publish it. Detection asks for it.
No check digit is known for the thirteen-digit numbers and the `CI` ones, which stay unchecked.

## Notes

The latest summary must match the first scan. Explicit offsets are preserved,
and offset-free clocks remain local. A larger event counter or the output cap
marks history incomplete so enabled providers can complete it.

Stages follow operation codes, and delivery requires affirmative wording.
"Zending nog niet ontvangen of verwerkt" means the sender announced the parcel
and GOFO has not received it yet. "Bezorging mislukt" is a failed attempt,
whatever reason follows it; the client's generic alert category stays an
exception. The client's return category establishes a return to the sender.
The estimate, its window, the weight, the text under a failed scan and where the parcel was left are read as [GOFO France](../gofo-fr/README.md) describes.
A scan's place is the town, GOFO's own name for its regional facility, or, for a delivery, the
street, the town and the province.

## Limitations

An empty result, or a parcel listed without scans, is a `NoHistoryError`: GOFO
answers a label not yet scanned and one it never issued alike, so it stays
inconclusive rather than not-found. Proof images, whether a delivery code was
asked, the text under any other scan and unrelated references are excluded.

## Live test

Set `GOFO_NL_TRACKING_NUMBER` outside Git and run
`npm run test:carriers:live -- carriers/gofo-nl/adapter.live.test.ts`.
Optionally set `GOFO_NL_UNKNOWN_NUMBER` to check an inconclusive empty response.
