# GOFO Spain

Tracks the Spanish GOFO network, including its CIRRO Parcel waybills, through
the official anonymous JSON service. Other GOFO national services have separate
carrier ids.

## How it works

One bounded `POST /es/open-api/official/track/queryTrackV2` submits `numberList`
with the Spanish `lang` header, as the official
[tracking client](https://www.gofo.com/es/tracking-results/) does. No token,
session or browser is needed. HTTP recognition uses the same identity checks.
The adapter shares the French, Italian and Dutch regional client.

The whole requested identifier must match one record's national waybill or its
explicitly paired reference, with a Spanish destination. The
[customer support page](https://www.gofo.com/es/contact-us/) says tracking
numbers start `CIES` or `GFES`, followed by 13 or 14 digits.

A `GF` waybill of fourteen digits opens with the year and the day of the year and closes with
a check digit: the second, fourth, … twelfth digits are doubled, nine less above nine, and the
last brings the sum to a multiple of ten. GOFO does not publish it. Detection asks for it.
No check digit is known for the thirteen-digit numbers and the `CI` ones, which stay unchecked.

## Notes

The latest summary must match the first scan. Explicit offsets are preserved,
and offset-free clocks remain local. A hub named `GOFO-` and its area's letters,
or the country alone, is no town, so such a scan has no place. A larger event
counter or the output cap marks history incomplete so enabled providers can
complete it.

Stages follow operation codes, and delivery requires affirmative wording.
"Pedido recibido" means the sender announced the parcel and GOFO is still
waiting for it. "Entrega fallida" is a failed attempt, and its reason, which GOFO
gives only in the text under the scan as `Motivo: …`, joins the scan's sentence. The
client's generic alert category stays an exception. A return to the sorting centre after a
delivery problem is an exception; the client's return category establishes a
return to the sender. The service name is retained as the carrier supplies it.

## Limitations

An empty result, or a parcel listed without scans, is a `NoHistoryError`: GOFO
answers a label not yet scanned and one it never issued alike, so it stays
inconclusive rather than not-found. Proof images, whether a delivery code was
asked, the rest of the support text under a scan and unrelated references are excluded.
Weight has no verified unit. `expected_delivery` is GOFO's
`expectedDeliveryTime`, kept as a date until the parcel is delivered or returned.
A filled `edtStartTime` or `edtEndTime`, which the adapter does not read yet, is
named in `unread_estimates`.

## Live test

Set `GOFO_ES_TRACKING_NUMBER` outside Git and run
`npm run test:carriers:live -- carriers/gofo-es/adapter.live.test.ts`.
Optionally set `GOFO_ES_UNKNOWN_NUMBER` to check an inconclusive empty response.
