# JYKJ

Tracks shipments of JYKJ (深圳美迎跨境供应链), a Shenzhen forwarder of small parcels for online sellers whose
site is jykjwl.cn, on its line into the United States. 17TRACK and TrackingMore list it as MYWL and JYKJ.

## How it works

The site opens JYKJ's own tenant of the Hualei (华磊) platform at `121.5.23.112:8082`, over plain HTTP. The
adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host, clocks and status map:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no row for the
   number, one POST of the same `documentCode` to `trackIndex.htm`, which settles not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup: a row says JYKJ holds the number.

## Notes

- JYKJ enters the flight, from the hand-over to the airline to the arrival abroad, together and often days ahead. A
  row written more than twelve hours before its own clock is held back as a planned step, and so are the
  platform's custom track rows (`CO_C_CR`), which follow every receipt at the warehouse at the same intervals. A
  universal provider that copies the tracker shows them all as scans.
- The US carriers that deliver are GOFO and YWE. The tracker copies their scans on the clock of the town that makes
  them: YWE's order at a town in Illinois is as many hours before JYKJ's own row of the same moment as Chicago's
  clock is behind Beijing's. GOFO's stations and label are dated on [GOFO's](../gofo/README.md) clocks, another
  scan on its town's. JYKJ's own rows are on Beijing's.
- YWE's order names its facility in the United States while the parcel is in China: the place is left out.
- GOFO's scans between its hubs come as "Package picked up by last-mile carrier", again and again, with their places.
- GOFO's support line, which its delivery ends with, is left out.
- The record names no delivery carrier and no number of theirs, so the result names none.

## Numbers

JYKJ's numbers have `MY` and twelve digits. [GDEX's](../gdex/README.md) have a digit fewer after the same letters
and [SPX Malaysia's](../spx-my/README.md) one more; no other carrier's rule takes twelve, so `jykj-1` offers them at
low confidence and recognition asks the tracker.

## Links

The tracker is plain HTTP only, so its links use plain HTTP, and the weekly canary lists the carrier instead of
probing it. A pasted link to the tracker's `trackIndex.htm` is read for its number.

## Testing

Set `JYKJ_TRACKING_NUMBER` (and `JYKJ_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/jykj`.
