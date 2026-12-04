# Shanghai Wanxiang International

Tracks shipments of Shanghai Wanxiang International (上海万翔国际物流有限公司), a Shanghai forwarder of express and
Amazon FBA freight. The waybill search on its site, wxexp.com, asks the site's `get_routeinfo.php`, which returns the
page of its own tracker for the number. It is not [Wanxiang International](../wanxiang-international/README.md)
(万祥国际), a forwarder on the T6 platform.

## How it works

Shanghai Wanxiang International runs its own tenant of the Hualei (华磊) platform at `122.51.127.203:8082`, whose
login page names the firm, and which answers over plain HTTP only. The adapter is the platform's
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No Shanghai Wanxiang International parcel has been seen. The tenant answers an unknown number with the platform's
  own no-row reply and bare echo page, which the shared reader reads unchanged; a found record is read in the layout
  the platform's other tenants give. Its own wordings have not been seen, so the shared wording rules stage the rows
  they read, and the rest keep no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The site's "多票追踪" link opens a MoreLink (client.morelink56.com) route page under the firm's token; the
  homepage search does not use it, and the adapter does not either.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from the
  forwarder's own and no delivery carrier is named.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the corpus
holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`.

## Testing

Set `SHANGHAI_WANXIANG_TRACKING_NUMBER` (and `SHANGHAI_WANXIANG_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/shanghai-wanxiang`.
