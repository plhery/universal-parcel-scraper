# Packlink

Packlink sells shipping with other carriers, such as Correos Express, SEUR and UPS, from its
consumer site and from Packlink PRO for businesses, in Spain and other European markets. Keavo, its
own-label service sold only through Packlink, is an alias. Its reference names the booking; the carrier that collects the parcel gives it its own number.
Tracked through the lookup its tracking pages make.

## How it works

1. `direct`: one `GET https://api.packlink.com/v1/trackings/{reference}`, as the tracking page
   sends it. It needs no cookie, token, key or browser. The JSON reply has the shipment's
   milestones and, for each parcel, the collecting carrier's number and the scans Packlink read
   from that carrier, oldest first.
2. `retry`: one more try when the request fails to reach the API or hangs. The first try gets
   half of the budget.

- The lookup takes only the Packlink reference, in capitals, so the reference is sent in
  capitals.
- An unknown reference is HTTP 404 with `{"messages":[{"message":"Not Found"}]}`. A 404 without
  a body or a redirect is a moved route.
- The shipment must echo the reference asked.
- Recognition makes the same request.

## Notes

- Each scan carries Packlink's own code and the collecting carrier's label. The label is the
  description, else Packlink's English wording for the code, and the code is the provider code.
- Packlink's offsets hold for some collecting carriers and are hours off for others, so a scan
  keeps only the wall clock the page shows a visitor in Spain, as `local_time`. Packlink's own
  milestones, read only while no parcel has a scan, are instants of its own clock.
- The scans of Correos, Poste Italiane, UPS and BRT are stamped an hour early while Spain keeps winter
  time: those carriers date the same scans an hour later. Their wall clock in Spain is then the scan's
  time in UTC and is read so. The reply does not name the carrier, so a label only one of them writes
  ("Salida de oficina de cambio") tells whose scans a parcel has. Their summer scans keep the wall clock alone.
- Packlink files some scans under a family's catch-all code that the label contradicts, such as
  a depot's receipt under `READY_FOR_COLLECTION` or a notice that the parcel has yet to reach
  the destination depot under `OUT_FOR_DELIVERY_INCIDENT`. Under those codes the label stages
  the scan, then the family. `DELIVERED_02` is a parcel waiting at a pickup point.
- `IN_TRANSIT` also hides what the label says: a customs hold, a round abroad, or a parcel on its
  way back to the sender. Those labels stage the scan whatever its code, and the scans of that
  parcel after its return starts are the way back.
- Notices that Packlink stopped following the carrier or found nothing yet have no stage.
- Parcels of one shipment usually repeat the same scans, which are kept once.
- The reply names the carrier's number but not the carrier, so `delivery_tracking_number` is
  the shipment's number, else its only parcel's, and the number's own detection decides any
  hand-off.
- Places are not kept: one shipment can carry the same town on every scan. Labels keep the phone
  numbers a carrier writes in them, which the stage does not read, and lose e-mail addresses and the
  signer's identity number. The page's public tracking id is not kept.

## Limitations

- No collecting carrier's name, weight, service, location, sender or recipient.
- The carrier's own number is not answered; it is tracked through its own carrier.
- Packlink forgets older bookings, which then read as not found.

## Numbers

A Packlink reference is two letters for the market, the four-digit year, `COM` for the consumer
site, `PRO` for Packlink PRO or `EBAY` for a label bought on eBay, and ten digits. Packlink's help
centre and its open-source shop modules print the `COM` and `PRO` layouts, its tracker answers the
`EBAY` references eBay sellers post in complaints, and no other carrier's rule takes any of them,
so the rule has high confidence. The ten digits of a `COM` or `PRO` reference open with a run of
zeros, so eleven digits opening with four zeros are such a reference with a zero typed twice, and
the number reads with one zero fewer. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

No address that opens one shipment is known, so no portal link is published. The search box on
Packlink's tracking pages sends the text typed to the same lookup.

## Testing

`PACKLINK_TRACKING_NUMBER=... PACKLINK_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/packlink`
