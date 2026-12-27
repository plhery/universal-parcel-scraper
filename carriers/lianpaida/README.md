# Lianpaida

Tracks shipments of Lianpaida (联派达, 佛山联派达国际供应链有限公司), a Foshan forwarder. Its site, lianpaida.com, links this tracker.

## How it works

Lianpaida runs its own tenant of the Hualei (华磊) platform at `159.75.235.87:8082`, which answers over plain
HTTP only. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- A record on the line to the Netherlands keeps Lianpaida's number as its tracking number and GOFO's
  as the channel's transfer number, without a channel. The result hands the parcel to GOFO
  Netherlands under that number when GOFO's own rule claims it whole.
- The line writes the platform's order row a second time after the receiving point has the parcel.
  It moves nothing, so the parcel keeps its stage.
- The rows that name the day a flight is expected to leave or to land are forecasts and keep the
  stage of the scan before them.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- GOFO Netherlands is the only delivery carrier seen; another line's carrier is not named.
- No delivery estimate or weight.

## Numbers

Its numbers are `LPD` and eleven digits. No public page shows one, so the corpus holds a made-up
one. The rule is low; recognition asks the tracker, which files the parcel when it knows it.
17TRACK names the carrier `LPD`.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`.

## Testing

Set `LIANPAIDA_TRACKING_NUMBER` (and `LIANPAIDA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/lianpaida`.
