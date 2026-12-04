# BYond Global Ship

Tracks shipments of BYond Global Ship (比洋云仓, 深圳市比洋云仓物流科技有限公司), a Shenzhen fulfilment and freight
firm: one-piece drop shipping from its warehouses, first-leg air, sea, road and rail freight, and warehousing. Its site
is byondglobalship.com; its mail service sits on byondexpress.com.

## How it works

The query page on its site, `www.byondglobalship.com/html/query.html?no=<number>`, reads the firm's own tenant of the
Hualei (华磊) platform at `45.117.195.246:8082`, which answers over plain HTTP only. The adapter is the platform's
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, the call the site's query page makes, then, when the
   interface holds no row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No BYond Global Ship parcel has been seen. The tenant answers an unknown number with the platform's own no-row reply
  (`未查询到轨迹`) and bare echo page, which the shared reader reads unchanged; a found record is read in the layout the
  platform's other tenants give. Its own wordings have not been seen, so the shared wording rules stage the rows they
  read, and the rest keep no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row keeps its wall
  clock.
- Neither the site nor the tracker serves HTTPS, so links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from the firm's own and no
  delivery carrier is named.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`. Links to the site's query page
(`no`) are read too.

## Testing

Set `BYOND_GLOBAL_SHIP_TRACKING_NUMBER` (and `BYOND_GLOBAL_SHIP_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/byond-global-ship`.
