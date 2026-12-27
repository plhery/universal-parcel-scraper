# GOFO France

Tracks the French GOFO network, including its CIRRO Parcel waybills, through
the official anonymous JSON service. Other GOFO national services have separate
carrier ids.

## How it works

One bounded `POST /fr/open-api/official/track/queryTrackV2` submits `numberList`
with the French `lang` header, as the official
[tracking client](https://www.gofo.com/fr/tracking-results/) does. No token,
session or browser is needed. HTTP recognition uses the same identity checks.

The whole requested identifier must match `trackingNumber` or `waybillNo` in one
record. Its national waybill and destination must establish French scope.
The shipper's reference is free text, missing on some records, as the official
client allows, so a waybill binds its record without it.
The [customer support page](https://www.gofo.com/fr/contact-us/) describes the
national identifier families. A shipper's reference of `PK` and twenty digits needs
its printed hyphens restored after package normalization; an unpunctuated request
returns no history. GOFO also answers by the references of shopping agents, `Y`, a date
and ten digits, which Hipobuy closes with `W` and a digit. Only some of an agent's French
parcels go to GOFO, so detection suggests the reference and the lookup confirms it.

A `GF` waybill of fourteen digits opens with the year and the day of the year and closes with
a check digit: the second, fourth, … twelfth digits are doubled, nine less above nine, and the
last brings the sum to a multiple of ten. GOFO does not publish it. Detection asks for it.
No check digit is known for the thirteen-digit numbers and the `CI` ones, which stay unchecked.

## Notes

The latest summary must match the first scan. The client renders the list in
its returned order; equal and unresolved clocks keep that order. Explicit
offsets are preserved, and offset-free clocks remain local. Code 100, the sender
preparing the parcel, is the order's creation: GOFO states it on `+02:00` all
year, and the record's `createTime` gives the same instant on France's clock. A hub named by its
code, the department's number and its own (`75-LED`) or `GOFO-` and its area's
letters, is no town, nor is a regional agency's station code, three or four letters
without a vowel (`MSL` in Marseille), nor the country alone, so such a scan has no place.
Some scans write the town in capitals; it takes the case the other scans use. Delivery
scans join the town and its department without a space (`Bezons,Val-d'Oise`); the place
takes one after each comma, in every country GOFO serves. A
larger event counter or the output cap marks history incomplete so enabled
providers can complete it.

Stages follow operation codes, with explicit failed-delivery wording refining
the alert category to a failed attempt. Delivery requires affirmative wording,
or GOFO's own summary: it can read `Delivered` while the list still ends with
the driver on the way, before the delivery scan comes. The parcel is then
delivered, in the client's word for it and without a delivery time. Over any
other latest scan the summary is not read.
A delivery scan keeps GOFO's sentence, which says where the parcel was left or to
whom it was handed, and in some countries the house number.
Preparing a parcel does not mean the carrier has received it, nor does a shipment in transit to GOFO, which the official client also keeps in its announced step. A sorting
centre taking the parcel in (202) is the acceptance when it is GOFO's first scan in a whole list;
the same code names later sorting centres, which are in transit. A return to the
sorting centre after a delivery problem is an exception; France's gives its reason only in the
text under the scan, `Motif : …`, which joins the scan's sentence as a failed delivery's does. The client's return
category establishes a return to the sender. The service name is retained as
the carrier supplies it. `expected_delivery` is GOFO's `expectedDeliveryTime`,
kept as a date until the parcel is delivered or returned. As in the client, `edtType` 2
replaces it with the window from `edtStartTime` to `edtEndTime` and 3 with the day of
`edtStartTime`; a window under another type is named in `unread_estimates`.
`weight` is in kilograms: TopYou states the same figure with its unit for a parcel it
hands to GOFO. After a failed round or on a problem, the text under the newest scan, which says what
happens next, is the `waiting_reason`, without the line that names GOFO's support. Where a delivery's
fixed words say the parcel was left, such as a mailbox or a neighbour, is the `delivery_note`. GOFO weighs some parcels again, and its figure then differs from the seller's.

## Limitations

An empty result, or a parcel listed without scans, is a `NoHistoryError`: GOFO
answers a label not yet scanned and one it never issued alike, so it stays
inconclusive rather than not-found. Proof images, whether a delivery code was
asked, the text under any other scan and unrelated references are excluded.

## Live test

Set `GOFO_FR_TRACKING_NUMBER` outside Git and run
`npm run test:carriers:live -- carriers/gofo-fr/adapter.live.test.ts`.
Optionally set `GOFO_FR_UNKNOWN_NUMBER` to check an inconclusive empty response.
