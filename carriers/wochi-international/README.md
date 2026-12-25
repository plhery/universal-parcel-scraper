# Wochi International Logistics

Tracks shipments of Wochi International Logistics (深圳市沃驰国际物流有限公司), a forwarder from Shenzhen. Its site, wochiexpress.cn, links the client sign-in and registration on the tracker's server. A commented-out link there points to [Muser](../muser/README.md)'s rtb56 tracker, which is not used.

## How it works

Wochi International Logistics runs its own tenant of the Hualei (华磊) platform at `175.178.67.204:8082`, which answers over plain
HTTP only. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The tenant answers an unknown number with the platform's own no-row reply and bare echo page,
  which the shared reader reads unchanged; a found record is read in the layout the platform's other
  tenants give. Its map ([status.ts](status.ts)) stages the wordings [statuses.json](statuses.json)
  lists, in Chinese or in Chinese and English, and reads the flight booked for the parcel as a notice
  that moves nothing; the shared wording rules stage the rest they read. In the United States the
  record relays GOFO's scans after the hand-over, its delivery with the support line GOFO appends,
  which the map reads without.
- The record writes Shenzhen, where the flight takes off, as "SZ", Eswatini's country code, so the
  adapter names that place Shenzhen.
- Every row is read on the platform's Beijing clock, the GOFO scans in the United States too: the
  tracker has written some down hours before a clock there reached them, and on such a clock a round
  would leave in the evening and deliver before dawn. The flight booked for the parcel comes at
  midnight, a day without an hour, so such a row keeps its day alone.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from the
  forwarder's own and no delivery carrier is named.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so the corpus holds only a
synthetic sample. Its tracker answers waybills of `WC`, ten digits and `CN`, which universal
providers also name as its; `wochi-international-1` suggests that layout at low confidence, and
recognition asks Wochi about it. Other parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`.

## Testing

Set `WOCHI_INTERNATIONAL_TRACKING_NUMBER` (and `WOCHI_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/wochi-international`.
