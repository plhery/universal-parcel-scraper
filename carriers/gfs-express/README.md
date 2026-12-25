# GFS Express

GFS Express delivers online orders and collects cash on delivery in the Gulf, Saudi Arabia, Kuwait
and the United Arab Emirates among them, mostly for Chinese brands. Its tracker runs on the
gateway of Fordeal's group. It also delivers marketplace orders in South Africa, on the same
tracker, under GE and thirteen digits. Detection only suggests GFS for those, since a number of
that shape has also been unknown to GFS and to every provider. `DGFS` and twelve digits is only
suggested as well.

## How it works

`direct`: one GET of `dwp.silk.outerPackageTracking`, version 2, on `gw.gfsxpress.com/gw`, the
call [GFS's tracking page](https://track.gfsxpress.com/) makes.
- The query carries the number and the language as JSON, the clock in milliseconds, and an MD5
  signature of the call's name, version, data and clock with the salt the page's gateway
  script gives every browser. A call without it, or signed otherwise, comes back with code
  3012, read as a changed reply.
- The answer lists one record per number, under `trackingNo`. Only the record of the number
  asked is read. Its scans come newest first, each with an English wording and seconds since
  the epoch. Rows of one second keep the reply's order.
- A number GFS does not hold comes back as its echo alone, like one it has not been given yet,
  so it stays inconclusive (`portal_not_found`) and the enabled universal providers answer.
- Code 3008 comes now and then for a signed call and not when the call is made again, so it
  is inconclusive too. Any other code but the answered 1001 is read as a changed reply.
- `toCountry` is the destination's English name. `fromCountry` is not kept.

## Notes

GFS writes the import clearance in steps. "Customs Clearance Completed" and "Finished" end it;
"Customs Clearance Delivery" and "Parcel picked up from customs" follow as the parcel leaves
customs for GFS's warehouse. The map reads all four as transit, where the shared rules read the
last two as customs steps. "Data Registed" is GFS's spelling.

After a round that did not deliver, a refused one too, GFS's call centre calls the customer and
lists each call as "Callcenter call - Start". The map leaves those rows without a stage, so the
failed round stays the parcel's stage. "We are trying to deliver your order", a notice GFS repeats every
few days, is in transit before a round and after one on its way, and keeps a failed round too.

Providers relay GFS's rows under GFS's name beside Cainiao's, and this map reads them, as it does
"Parcel received and inbound" and "Parcel sent" at GFS's warehouse at origin, which the shared rules
leave unread.

A parcel GFS sends by air itself has the flight's rows after its warehouse's: the airline's
acceptance, the flight's departure and its arrival. The map reads them all as transit, where the
shared rules would read the airline's acceptance as a first acceptance. GFS lists its estimates of
the departure and arrival among them too, dated when it wrote them and without the times they
estimate: they are not scans, and the history leaves them out.

Dealfy's tracker runs on the same gateway, and [Dealfy's adapter](../dealfy/README.md) asks this
host for its numbers.

## Numbers

No public page shows a GFS Express number. A parcel GFS's own tracker holds, and universal
providers file under GFS, has `CGD` and eleven digits. No other carrier in the catalog writes
`CGD`, so `gfs-express-1` names GFS Express with high confidence. A parcel bound for the United
Arab Emirates has `CGG` and eleven digits, which GFS's tracker holds and universal providers file
under GFS too, and `gfs-express-2` names GFS Express for it the same way. A parcel for Saudi
Arabia has `CGX` and eight digits, which GFS's tracker holds with its scans, and `gfs-express-3`
names GFS Express for it as well. The corpus holds made-up numbers in all three shapes.

GFS delivers AliExpress orders under these waybills, and Cainiao's tracker follows them from
China before GFS's first scan, with the export and flight legs GFS does not show. Detection lists
AliExpress in `origins`: while GFS holds only the label, the tracker asks Cainiao, and its movement
files the parcel under AliExpress with GFS proposed.

## Links

`track.gfsxpress.com/#/track-order?trackingStr=<number>` looks one number up, and the library reads
the number from that address.

The site is one page, whose footer lists the customer-support line for each country, its complaints
address and WhatsApp, so the help link is the home page.

## Testing

Set `GFS_EXPRESS_TRACKING_NUMBER` (and `GFS_EXPRESS_UNKNOWN_NUMBER` for the inconclusive answer)
outside the repository and run `npm run test:carriers:live -- carriers/gfs-express`.
