# GOFO Italy

Tracks the Italian GOFO network, including its CIRRO Parcel waybills, through
the official anonymous JSON service. Other GOFO national services have separate
carrier ids.

## How it works

One bounded `POST /it/open-api/official/track/queryTrackV2` submits `numberList`
with the Italian `lang` header, as the official
[tracking client](https://www.gofo.com/it/tracking-results/) does. No token,
session or browser is needed. HTTP recognition uses the same identity checks.

The whole requested identifier must match one record's national waybill or its
explicitly paired reference, with an Italian destination. The
[customer support page](https://www.gofo.com/it/contact-us/) describes the
national identifier families. A different GOFO-owned identifier is rejected
instead of treated as a shipper reference. A missing or free-text shipper
reference leaves the waybill to bind its record.

A `GF` waybill of fourteen digits opens with the year and the day of the year and closes with
a check digit: the second, fourth, … twelfth digits are doubled, nine less above nine, and the
last brings the sum to a multiple of ten. GOFO does not publish it. Detection asks for it.
No check digit is known for the thirteen-digit numbers and the `CI` ones, which stay unchecked.

Cainiao's tracker follows `GFIT` waybills of AliExpress parcels from China, before GOFO Italy
scans them. Detection lists [AliExpress](../aliexpress/README.md) in `origins` for a `GFIT`
waybill whose check digit holds, so while GOFO Italy holds only the label the tracker asks
Cainiao, files a moving parcel under AliExpress and proposes GOFO Italy.

## Notes

The latest summary must match the first scan. The client renders the list in
its returned order; equal and unresolved clocks keep that order. Explicit
offsets are preserved, and offset-free clocks remain local. A hub named by its code, its
province's two letters and its own (`FI-ARS`) or `GOFO-` and the province's (`GOFO-NA`), is no
town, nor is the country alone, so such a scan has no place. A larger event
counter or the output cap marks history incomplete so enabled providers can
complete it.

Stages follow operation codes, with explicit failed-delivery wording refining
the alert category to a failed attempt. Delivery requires affirmative wording.
Preparing a parcel does not mean the carrier has received it. A return to the
sorting centre after a delivery problem is an exception; the client's return
category establishes a return to the sender. The service name is retained as
the carrier supplies it. A delivery scan keeps GOFO's sentence, which says to whom
the parcel was handed or where it was left, and the house number.
`expected_delivery` is GOFO's `expectedDeliveryTime`,
kept as a date until the parcel is delivered or returned. A filled `edtStartTime`
or `edtEndTime`, which the adapter does not read yet, is named in
`unread_estimates`.

## Limitations

An empty result, or a parcel listed without scans, is a `NoHistoryError`: GOFO
answers a label not yet scanned and one it never issued alike, so it stays
inconclusive rather than not-found. Proof images, whether a delivery code was
asked, the support text under a scan and unrelated references are excluded.
Weight has no verified unit.

## Live test

Set `GOFO_IT_TRACKING_NUMBER` outside Git and run
`npm run test:carriers:live -- carriers/gofo-it/adapter.live.test.ts`.
Optionally set `GOFO_IT_UNKNOWN_NUMBER` to check an inconclusive empty response.
