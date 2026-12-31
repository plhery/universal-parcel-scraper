# Precision Deliveries

Precision Parcel and Package Deliveries is the Fastfrate Group's final-mile network in Canada.
It was the final-mile division of ASL Distribution and delivers parcels for Amazon and for
shipping platforms such as Stallion Express. ASL Distribution's tracking page sends final-mile
parcels to Precision's tracker. Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: an empty `POST` of `{}` to `/api/authentication` on `track.precisiondeliveries.com`
   opens the page's anonymous session: the reply sets a `token` cookie that lasts an hour. A
   `GET` of `/api/shipment-itemId/` followed by the number, with that cookie, answers with the
   parcel and its scans as JSON. It needs no key, captcha or browser. The session serves later
   lookups and is opened again shortly before it ends.
2. `refresh`: a 401 means the service ended the session. A new one is opened and the lookup
   asked once more. A 401 on a fresh session is a challenge.
3. `retry`: the requests once more when they fail to reach the site or hang. The first try gets
   half of the budget, so the retry fits in the rest. The lookup often takes over ten seconds to
   answer, so the budget is a minute.

- An unknown number is HTTP 404 with `{"error":"No item was found","itemId":…}`, naming the
  number. The same answer for another number is inconclusive. A 404 without it, a 410 or a
  redirect is a moved route. A 403 or a bot-check page is a challenge.

## Notes

- The parcel must name the whole number asked in `itemid`. The page also reads a list of
  parcels; the one that names the number is the answer.
- Each scan gives `scandatetime` in UTC and `scandatetimelocal`, the wall clock the page shows.
  Their difference is the scan's offset, and the event keeps the instant with it. The manifest
  row gives the same clock twice, and it is UTC's: on Canada's clocks manifests came after the
  parcel's first physical scan or after a lookup that had already returned them. A scan without
  the page's clock is on UTC too. A difference outside Canada's offsets stays `local_time`.
- Amazon parcels carry Amazon's scan codes, other parcels Precision's. The page's own code table
  files the out-for-delivery and delivery codes and Amazon's A3 return codes, which the map
  follows; the other codes mapped are those seen in replies. Amazon's `Return to FC` and the
  other A3 codes, EDI's return to shipper, send the parcel back to Amazon, so they are returned. `Manifest Scan`, code `1`, is the shipper's manifest before any
  physical scan. `Received at Terminal` is the first physical scan; after an earlier acceptance,
  another one is the parcel reaching a terminal again on its way, so it is in transit. A code the
  map does not name falls to the shared wording rules, and a route transfer has no stage. The
  sorting machine's rows, whose words start with `SCANSORT`, are left out, as on the page.
- The estimate is the calendar day of `edd`, dropped after a delivery and, as on the page, under a
  code the page files under returns.
- Every scan repeats the recipient's and shipper's names, addresses, phones and email. The
  recipient's name and address, the shipper's name and the weight, in pounds, are read. A delivered
  scan names who signed, `signed_by`, and carries the driver's note, such as where the parcel was
  left: it follows the scan's wording in brackets and is the `delivery_note`. The driver's name comes
  from the out-for-delivery and delivered scans; the others name a scanner or an account.
  The shipper's address, phones and email, signature and delivery images, coordinates, which end
  at the recipient's door, route, account, service code, which the page does not show, and
  piece count are not kept.
- A hub's scan is placed in its town, which the scanner's name opens with ("Oakville Inbound Scanner
  1"), else by the hub's code (`hubcd`): `SLMT` is Montréal, `SLOK` Oakville and `SLPK` Pickering, as
  the scanners that carry them are named. The first-mile scan has the code of the hub that will deliver.
- `tracknum` is the shipper's own reference, such as a shipping platform's number or an Amazon
  reference, not another carrier's tracking number, so it is not a hand-off. The page fetches
  the proof of delivery of some parcels from GLS by Precision's parcel id; the reply names no
  GLS number.
- Recognition makes the same lookup: a parcel is known, the 404 naming the number unknown.

## Limitations

- Precision's own return codes and exception codes have not been seen in replies. The page
  files its return codes under returns, but they are not mapped: a return to the terminal may
  only be a parcel brought back after a missed delivery. Their wording goes through the shared
  rules.
- A manifest and a delivery have no place, and the page shows no service.

## Numbers

Archived replies of its tracking API show two layouts: ASL and ten digits, and PRE, six digits
and five letters or digits. The ASL rule is high because the prefix is the network's former
name and no other carrier uses the layout. The PRE layout is low confidence, since three
letters are a short prefix, and recognition asks Precision's tracker about it. A shipping platform's own reference on the same parcel belongs to that platform,
such as stallion-express. The adapter takes the shape the tracking links carry: three letters,
a digit and nine to twenty letters or digits. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

`track.precisiondeliveries.com/` followed by the number opens one parcel. Archived lookups
sometimes repeat the number in a `tracking` query parameter.

## Testing

`npm run test:carriers:live -- carriers/precision-deliveries`, with
`PRECISION_DELIVERIES_TRACKING_NUMBER` and optionally `PRECISION_DELIVERIES_UNKNOWN_NUMBER` set
outside the repository.
