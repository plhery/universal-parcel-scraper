# Russian Post

Tracks domestic Russian Post barcodes and postal S10 items through the anonymous JSON read
used by the official tracking page.

## Retrieval

One `direct` GET reads `www.pochta.ru/api/tracking/api/v1/trackings/detailed` with `language=en`
and the whole item in `track-numbers`. The returned `trackingItem.barcode` must match exactly.
The read needs no account, page bootstrap, session cookie or CSRF token.

Unknown identifiers receive an echoed `IN_PROGRESS` shell with no operations. That stays
inconclusive; it does not prove shipment existence or absence. HTTP 417 is the foreign-network
block, and an unavailable API route is a transport failure.

Only real tracking-history operations are read, each placed at its city, office postcode and
country. The recipient's name is read; planned events, the sender, payment information and
account fields are not. The item's weight and destination country come with it, and the day Russian
Post expects to deliver while the reply says the date can be shown (`expectedDeliveryDateAvailable`)
and the item is on its way. Scan timestamps retain the
offset the source states. The summary's clock does not replace those scan clocks. An export scan
can come twice: the second copy is rounded to the minute and writes UTC's wall clock under the
local offset, so it lands hours before the scans that preceded it. An export copy whose clock,
read as UTC, falls within two minutes of the same operation at the same place is dropped. Other
operations are not copied so: two sortings in one city hours apart are both scans. A city the
feed gives as a number alone, as at some sorting centres, names no place: the scan keeps the
country.

A return operation starts the return leg. Later sorting, transport, a round or a wait at a post
office is the return under way, an exception; a delivery operation completes a return only with
that leg's context or the carrier's return flag. A return that reaches the store for unclaimed
mail (forwarding to storage, types 7, 15 and 23) is called off: the item no longer goes to its
sender, and it and its later scans stay an exception. A forwarded item (type 4) stays active. The
single-scan status map leaves delivery codes for the adapter to interpret with that context.

Operations are staged by their type and attribute codes. Every type 1 operation is the acceptance,
whatever its attribute, and every type 3 one the return. Type 44, "Acceptance is rejected", is the
post refusing the item from its sender, a problem until it takes the item after all. The codes the page has not shown yet are
mapped from the operation list of the open-source
[lapaygroup/RussianPost](https://github.com/lapaygroup/RussianPost/blob/master/src/StatusList.php)
client, a copy of Russian Post's own, which names each operation in Russian. It tells apart what the
page labels alike: an attempted delivery (types 12 and 42) can be an absence, a refusal, a loss or a
date the addressee asked for.

A delivery to the addressee stays the stage, and heads the status, while only sorting or transport
scans follow it: a sorting office can scan an item days after it was handed over. Any other scan
after the delivery, such as an arrival at a post office or a return, is the stage again, except an
attempted delivery a post abroad logs in the delivery's own minute.

"Available for pickup at the Post Office" (8.2) is the item's arrival at the place of delivery. At a
Russian post office the item then waits for its addressee. Abroad it is the destination post's
delivery office receiving the item before its round, so the item is still on its way; only after
an attempted delivery does it wait there. The same operation labelled "Delivered to the courier" is
an item a courier will bring, which nobody collects.

A delivery slot booked, moved or given up (types 53 to 55) moves nothing and keeps the stage of the
scan before it.

The English feed gives some labels in Russian, such as the simplified pre-filled and prepaid
acceptances and a delivery slot. Their entries in `statuses.json` give the English the adapter shows instead, and a row
stored with the Russian label is taken over by the English one at the same instant and place.

While an item waits at a post office, `lastDayInOps` is its pickup deadline: the last day itself.
`endStorageDate` beside it is the midnight that ends that day.

The scan that puts an item at a post office gives the office's town and postcode. The read behind the
website's page of that office gives its street, for the `pickup_point`, once the item waits there or
was collected there ([office.ts](office.ts)). While it waits, the same answer gives the office's opening hours
(`pickup_hours`), its breaks taken out, on the clock of its postcode's region. Its phones and load are not read,
and without that answer the item has no pickup point.

## Network access

The website, its tracking API and its office read require Russian egress. Consumers supply an appropriately routed
`fetcher`; no proxy credentials are bundled in the package.

## Numbers

Domestic Russian Post numbers are fourteen digits, as users quote them on gdeposylka: the
accepting office's six-digit postcode, seven digits and a GS1 check digit. Fourteen digits are
shared with several carriers. Russian postcodes never start with 8, yet the numbers starting with
80 that users and providers report are Russian Post's, so `russian-post-1` puts Russian Post
first for those when the check digit passes. It stays a suggestion: the other carriers' numbers of
that length are not ruled out. A number that starts with a Russian postcode's first digit (1, 2, 3,
4 or 6) and passes the check digit is suggested too (`russian-post-domestic`); recognition asks
Russian Post about it among the first for a lookup from Russia or from no known country, and for
one from another country only once every other carrier has missed it (`servedCountriesOnly`):
people follow parcels to Russia from abroad too, where fourteen digits are mostly DPD's or
Hermes's. The adapter accepts other domestic barcodes with a passing check digit when Russian Post
is explicitly selected. Russian Post's tracker returns the journey
of the parcels, EMS, letter and registered items it sends abroad, so detection names it for
[UPU S10](https://www.upu.int/UPU/media/upu/files/postalSolutions/programmesAndServices/standards/S10-12.pdf)
codes ending RU that start C, E, L or R, as for the neighbouring posts. For the other RU codes the
suffix names the issuing country, not the deliverer: they stay with the generic postal carrier.

## Other official routes

The Android app (`com.octopod.russianpost.client.android`) uses
`mobileapp.russianpost.ru/mobile-api/method/<version>/`, which answers from abroad but disables
tracking for anonymous installs. Its `track.item.get` and `track.item.create` require a Pochta ID
login. The SOAP service at `tracking.russianpost.ru/rtm34` also requires account credentials.
Neither is needed for the public website read.

## Testing

Set `RUSSIAN_POST_TRACKING_NUMBER`, optionally `RUSSIAN_POST_UNKNOWN_NUMBER`, and
`RUSSIAN_POST_PROXY_URL` outside Git, then run:

```sh
npm run test:carriers:live -- carriers/russian-post
```
