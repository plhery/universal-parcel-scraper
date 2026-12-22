# Xinlian Logistics

Tracks shipments of Xinlian Logistics (福建新联物流有限公司), a Fujian logistics firm. The tracking box on its site, hmagua.cn, opens the tracker's page for the number.

## How it works

Xinlian Logistics runs its own tenant of the Hualei (华磊) platform at `175.178.55.159:8082`, which answers over plain
HTTP only. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- One parcel has been seen, in the layout the platform's other tenants give. The shared wording rules
  stage the rows they read, and the rest keep no stage. The tenant answers an unknown number with the
  platform's own no-row reply and bare echo page.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- One number does not establish the forwarder's shape, so a delivery carrier's number in the record is not told from the
  forwarder's own and no delivery carrier is named.
- No delivery estimate or weight.

## Numbers

The one public waybill is AX, ten digits and CD, which its tracker answers. One number is too few for a rule:
parcels reach the carrier by an explicit choice or a universal provider's carrier name. The samples and
their sources are in [`numbers.json`](numbers.json).

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`.

## Testing

Set `XINLIAN_LOGISTICS_TRACKING_NUMBER` (and `XINLIAN_LOGISTICS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/xinlian-logistics`.
