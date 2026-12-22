# SPL Express

Tracks shipments of SPL Express (深圳市海港极速达物流有限公司), a Shenzhen forwarder in Luohu selling e-commerce small-parcel services abroad. TrackingMore lists it as SPL Express, with its site, www.spl-express.com.

## How it works

SPL Express runs its own tenant of the Hualei (华磊) platform at `114.132.226.136:8082`, which answers
over plain HTTP only. Its tracking link opens it. The adapter is the platform's
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No SPL Express parcel has been seen. The tenant answers an unknown number with the platform's own
  no-row reply and bare echo page, which the shared reader reads unchanged; a found record is read
  in the layout the platform's other tenants give. Its own wordings have not been seen, so the
  shared wording rules stage the rows they read, and the rest keep no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The tracker serves no HTTPS, so the catalog links no tracking page and the weekly canary probes
  the carrier's site.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from the
  forwarder's own and no delivery carrier is named.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the corpus
holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name.

## Links

Links to the tracker's `trackIndex.htm` give the number as `documentCode`.

## Testing

Set `SPL_EXPRESS_TRACKING_NUMBER` (and `SPL_EXPRESS_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run
`npm run test:carriers:live -- carriers/spl-express`.
