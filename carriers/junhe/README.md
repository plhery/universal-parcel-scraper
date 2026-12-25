# Junhe

Tracks shipments of Junhe (骏和国际, Junhe Guoji), a Chinese forwarder with a line to France that Colissimo delivers.
Its site is www.gghjtd.com. [17TRACK](https://www.17track.net/en/carriers/junhe) lists it under the same name.

## How it works

The waybill box of the site opens a tracker on port 8082 of the site's own host, a tenant of the
Hualei (华磊) platform. It answers over plain HTTP only. The adapter is the platform's
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host and status map:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key or browser is needed.

## Notes

- A record keeps Junhe's number as its invoice number and Colissimo's as its tracking number,
  without a channel. The result hands the parcel to La Poste under that number when La Poste's own
  rule claims it whole.
- The rows come on several clocks, which the record does not name, so a row keeps its wall clock. The
  line's record of the order stands eight hours before Colissimo's of the same moment: they are read
  on UTC and on Beijing's clock ([clock.ts](clock.ts)), the two that are always eight hours apart.
- The booked flight's day is a notice: it keeps the stage of the scan before it.

## Limitations

- La Poste is the only delivery carrier seen; another line's carrier is not named.
- No delivery estimate or weight.

## Numbers

Junhe's numbers are `JHE`, ten digits and `CN`. No public page shows one, so the corpus holds a
made-up one. The rule is low; recognition asks the tracker, which files the parcel when it knows it.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`, over plain
HTTP. The weekly canary takes HTTPS only, so it lists the carrier instead of probing it.

## Testing

Set `JUNHE_TRACKING_NUMBER` (and `JUNHE_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/junhe`.
