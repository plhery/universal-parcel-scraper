# ED POST

Tracks shipments of ED POST (易德国际, 易德供应链有限公司), a Guangzhou cross-border forwarder whose
site is 666post.com and whose European lines hand parcels to GOFO in the Netherlands and France and DHL in
Germany, and its line to Brazil to J&T Express Brazil, on its own tenant of the Hualei (华磊) forwarder platform. The client is shared with
[GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host, its
clocks and its status map.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `www.666post.com:8082`, then, when the interface holds no row for the number, one POST of the
   same `documentCode` to the tracking page `trackIndex.htm`, which settles not-found
   ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The site's tracking page calls the same tracker through a proxy, `/sz56t/selectTrack.htm` on
  port 80, which answers byte for byte the same. The adapter asks the tracker the site's header
  links to, on port 8082, as every other tenant does, so the shared client needs no path prefix.
- The record's tracking number is the delivery carrier's, without a channel name: GOFO's on the
  lines to the Netherlands and France, DHL's on the line to Germany. It is named only when that carrier's own
  rule claims the number whole. ED POST's own numbers start `YDP` and end `YQ`.
- The forwarder's rows are on the platform's Beijing clock. The rows it copies from the delivery
  carrier keep that carrier's wall clock: GOFO's label row reads exactly seven hours before the
  order's registration. DHL's rows are dated on DHL's clock in Germany
  ([dhl-rows.ts](../gzyl/dhl-rows.ts)); GOFO's keeps its wall clock alone in the Netherlands. On the
  line to France the tracker copies GOFO's scans without their towns: they are dated on Paris's clock when the
  record also holds GOFO France's data row ("Your package is being prepared by the sender …"), as GOFO France
  gives the same scans at the same digits. J&T Express Brazil's are
  dated on Brasília's clock, which J&T keeps across Brazil.
- The tracker glues its own status to the end of the rows it copies from the delivery carrier
  (DHL's `…to DHLtransit`, J&T Express Brazil's `【…】Arrival【…】transit`); it is dropped.
- J&T Express Brazil's rows name the city, branch, courier or signee in brackets, the courier's
  name glued to the words around it; the map reads them by those words. GBK loses the ç and ã of
  its customs rows, which the shared cleaning puts back. The record gives these rows no place, so the
  city they start with is theirs, with the ã of `São` and `João` put back; a name that lacks another
  letter gives none. A row stored with the glued status, with a space for the lost letter or without
  its city is taken over by the same row read now ([identity.ts](identity.ts)).
- The booked flight's departure (`Estimated flight departure time (ETD: …)`) and DHL's
  preferred-neighbour row are notices: they keep the stage of the scan before them.
- The tracker writes the spaces of its registration row as question marks; the shared cleaning
  reads them back as spaces.
- The record's product name is the service name and its destination the destination country.

## Limitations

GOFO's and DHL's later scans come only as far as the tracker copies them. No delivery estimate or
weight. From data centres in the United States the tracking page answers the search with its empty
form, which leaves the number out, so a lookup from there settles nothing.

## Numbers

The samples come from a tracking directory's Yide International page. ED POST numbers its orders
`YDP`, two letters, ten digits and `YQ`, and its tracker answers a reader's number of that layout,
so a high rule claims it.

## Links

The tracker's `trackIndex.htm?documentCode=` opens one number, on port 8082 or through the site's
`/sz56t` proxy. The tracker is plain HTTP, so portal links use it, and the weekly canary lists the
carrier instead of probing it.

## Testing

`ED_POST_TRACKING_NUMBER=… npm run test:carriers:live -- carriers/ed-post`, with the number set
outside the repository. The unknown-number case asks for an invented number, or
`ED_POST_UNKNOWN_NUMBER` when set.
