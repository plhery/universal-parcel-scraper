# Airmia

Tracks shipments of Airmia (航美供应链), a Shenzhen forwarder of cross-border e-commerce parcels. Its site is airmia.cn.

## How it works

Airmia runs its own tenant of the Hualei (华磊) platform at `www.airmia.cn:8082`, which answers over plain
HTTP only. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The tenant answers an unknown number with the platform's own no-row reply and bare echo page,
  which the shared reader reads unchanged; a found record comes in the layout the platform's other
  tenants give. Its map ([status.ts](status.ts)) stages the wordings [statuses.json](statuses.json)
  lists, in Chinese and English; the shared wording rules stage the rest they read.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- A delivery carrier's number in the record is not told from the forwarder's own, so no delivery
  carrier is named.
- No delivery estimate or weight.

## Numbers

Airmia's waybills are HM, for 航美 (Hangmei), and sixteen digits, the layout a universal provider
named Airmia for and its tracker then answered. Few such waybills are known, so `airmia-1` offers the
carrier at low confidence and recognition settles it.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`.

## Testing

Set `AIRMIA_TRACKING_NUMBER` (and `AIRMIA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/airmia`.
