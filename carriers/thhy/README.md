# Tianhui Hengyuan

Tracks shipments of Tianhui Hengyuan (天汇恒源, also written TH or THHY), a Chinese forwarder,
on its own tenant of the Hualei (华磊) forwarder platform. The client is shared with
[GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host and
status map.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `134.175.221.174:8082`, then, when the interface holds no row for the number, one POST of the
   same `documentCode` to the tracking page `trackIndex.htm`, which settles not-found
   ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only, on a bare address. No account, key, cookie, CAPTCHA or browser
is needed.

## Notes

- After the forwarder's own two scans, its custom track product (named 轨迹定制, a customised
  track) shows rows that read like China Post's, all on the same second of the minute, a whole
  number of six minutes apart, and coded `CO_C_CR`. They are no scans and are held back, as on
  every tenant ([GZYL](../gzyl/README.md)).
- A row's kind code (`ARRIVAL`, `SHIPMENT`, `CO_C_CR`) is kept as the provider code; it groups
  many wordings, so the stage comes from the wording in [status.ts](status.ts).
- The forwarder's departure and the platform's own row come only in Chinese. They show the
  English the platform's other tenants give them, the `english` of their entries in
  [statuses.json](statuses.json), and the map stages them by either wording. A row stored in
  Chinese is taken over by its English at the same instant and place ([identity.ts](identity.ts)).
  The map keeps the custom track product's wordings and their English, for the copies a
  provider relays.
- Scan times are wall clocks without an offset, on the tracker's Beijing clock abroad too, as
  [GZYL's](../gzyl/README.md) are, and are read on it. A partner line's landing (`International
  flight has arrived`) is the exception: it is at the destination's wall clock and keeps it, as on
  Beijing's the flight landed hours before its own take-off row. Listed, it follows that take-off.
- A record can hold the delivery carrier's number as its transfer number with no channel named.
  When SpeedX's own rule claims that number whole, the result names SpeedX with it.

## Limitations

A reference stored without its dashes is not found. The custom track product's rows cannot be
checked against a post's tracker: the only delivery carrier's number a record is known to hold is
SpeedX's.

## Numbers

Tianhui Hengyuan's waybills are AT, ten digits and TH, or TH, eleven digits and CN, made by Hualei
number rules; TH is the forwarder's short name. Every parcel of these shapes the app tracked was on
its tracker, and no other carrier's rule takes them, so the rules name the carrier with high
confidence. A new waybill can reach the tracker a while after the label is made. No public number has
been found, so the corpus holds synthetic ones.

## Testing

`npm run test:carriers:live -- carriers/thhy`, with `THHY_TRACKING_NUMBER` and optionally
`THHY_UNKNOWN_NUMBER` set outside the repository.
