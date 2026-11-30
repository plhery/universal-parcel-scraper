# Tongyhang

Tracks shipments of Tongyhang (通云航, 通云航国际供应链, 深圳市通云航国际物流), a Shenzhen
forwarder whose site is tongyhang.com, on its lines to the United States, delivered by USPS, and
to France, delivered by Colissimo. ParcelsApp calls it Tongy Hang and Track123 TYH, the name its
lines carry.

## How it works

The tracker is Tongyhang's own tenant of the Hualei (华磊) platform, which answers at
`101.33.226.222:8082` over plain HTTP. The adapter is the platform's
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host, row reading and status map:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup.

## Notes

- Rows keep their wall clocks. The record states no zone, and the rows it copies from USPS and
  Colissimo come on their own clocks. USPS's row at midnight carries only its day.
- The tracker copies one USPS scan up to three times at the same minute and place: alone, with
  USPS's category ahead or its detail or forecast after it, and with USPS's explanation after an
  arrow, which repeats the place and, on a delivery, the recipient's town. The explanation is cut
  and the shorter copy stays.
- The line writes some rows with a country's code ahead of the wording, as
  `US,InTransit_CustomsReleased`; such a row is placed in that country.
- USPS's acceptance is a hand-over, in transit: Tongyhang accepted the parcel in Shenzhen.
- The destination post's records of the label, written after Tongyhang's first scan, move nothing.
- Colissimo's round put off "en raison d'une situation indépendante de notre volonté" is a delay,
  not an attempt at the door, as La Poste reads it.
- The interface replies in GBK, which has no ô: the shared reader restores it in the words those
  rows use.

## Limitations

- A record names no delivery carrier and holds none of its numbers, so the result names neither.

## Numbers

Tongyhang's waybills are `TYHZX` and ten digits; ParcelPanel's page for it offered them to try.
No other carrier's rule takes the shape, so the rule is high.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`, over plain
HTTP. The weekly canary takes HTTPS only, so it lists the carrier instead of probing it.

## Testing

Set `TONGYHANG_TRACKING_NUMBER` (and `TONGYHANG_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/tongyhang`.
