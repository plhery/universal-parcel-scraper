# USKY Express

Tracks shipments of USKY Express (全酋通物流供应链有限公司), a Guangdong cross-border e-commerce forwarder serving the Middle East market, with a site in Chinese, English and Arabic. Ship24 and Track123 list it as Usky Express and 17TRACK, ParcelsApp and TrackingMore as Usky, with its site, www.uskyexpress.com.

## How it works

Its tracking page at `www.uskyexpress.com/en/track` posts the number to `/sz56t/selectTrack.htm`, a path under
which the site passes on its Hualei (华磊) tenant over plain HTTP only; the tenant's own host is not shown. The
same path serves the tenant's tracking page, `trackIndex.htm`. The adapter is the platform's
([hualei.ts](../gzyl/hualei.ts)) with that path as the tenant's address:

1. `direct`: one `GET http://www.uskyexpress.com/sz56t/selectTrack.htm?documentCode=<number>`, then, when the
   interface holds no row for the number, one POST of the same `documentCode` to `/sz56t/trackIndex.htm`, which
   settles not-found.
2. `retry`: the same read once more after a request fails to reach the site or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No USKY Express parcel has been seen. The tenant answers an unknown number with the platform's own no-row reply
  and bare echo page, which the shared reader reads unchanged; a found record is read in the layout the
  platform's other tenants give. Its own wordings have not been seen, so the shared wording rules stage the rows
  they read, and the rest keep no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row keeps its wall
  clock.
- The site's tracking page also shows the piece count, the weight and the shipper's reference; none is
  read.
- The site serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier instead of
  probing it.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from the forwarder's own and no
  delivery carrier is named.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

Tracking links open the relayed `trackIndex.htm` under `/sz56t/` with the number as `documentCode`.

## Testing

Set `USKY_EXPRESS_TRACKING_NUMBER` (and `USKY_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/usky-express`.
