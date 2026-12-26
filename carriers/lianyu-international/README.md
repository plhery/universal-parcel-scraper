# Lianyu International

Tracks shipments of Lianyu International, a forwarder from Shenzhen. Its site, lygjexpress.cn, links the tracker.

## How it works

Lianyu International runs its own tenant of the Hualei (华磊) platform at `www.lygjexpress.cn:8082`, which answers over plain
HTTP only. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The tenant answers an unknown number with the platform's own no-row reply and bare echo page,
  which the shared reader reads unchanged; a found record is read in the layout the platform's
  other tenants give. The carrier's map stages the platform's own rows in Chinese, which the shared
  wording rules do not read, and the export declaration done before the flight, which they would read
  as customs; the shared rules stage the partners' rows.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- DHL's row for a parcel at a retail outlet names the outlet's street and town, which is the pickup point.
- DHL's "Being delivered." comes hours after a missed delivery, while the parcel is held for the outlet: it is a
  notice, no second round.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- A delivery carrier's number in the record is not told from the forwarder's own, so no delivery
  carrier is named.
- No delivery estimate or weight.

## Numbers

A shipment has a number of LY and thirteen digits and a tracking number of ASD and seven digits,
and the tracker answers either with the same history; the ASD number becomes the canonical
tracking number. No public page shows either, and no other carrier is known to issue LY and
thirteen digits, so `lianyu-international-1` and `lianyu-international-2` are low and recognition
asks the tracker. Australia Post's ten-character consignment rule also takes ASD and seven digits.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`.

## Testing

Set `LIANYU_INTERNATIONAL_TRACKING_NUMBER` (and `LIANYU_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/lianyu-international`.
