# YSD Post

Tracks shipments of YSD Post (优时达, 深圳市优时达供应链有限公司), a Shenzhen forwarder whose
site is ysdpost.com, on its lines to the United States, Canada and Germany. Parcels fly from Hong
Kong; at the destination a delivery network takes them over, and the tracker copies its scans into
its own record. The client is shared with [GZYL](../gzyl/README.md), whose README
describes the Hualei (华磊) platform.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on YSD's tracker at
   `106.55.233.167:8082`, then, when the interface holds no row for the number, one POST of the
   same `documentCode` to the tracking page `trackIndex.htm`, which settles not-found
   ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only, on a bare address that can move. No account, key or browser is
needed. The page answers the posted number with the platform's picture check, which the adapter
reads as [GZYL's README](../gzyl/README.md) describes. The site's own tracking box sends visitors to
17TRACK, so the adapter asks the tracker its client login sits on.

## Notes

- The line's rows in mainland China and at Hong Kong's airport are read on Beijing's clock, and
  so is any row the platform wrote as it happened, such as a customs check without a place. The
  destination's rows, which the platform imports hours or days later, keep their wall clocks.
  Canada Post's pickup is the exception: Canada Post's own reply labels it UTC, and the line
  copies those digits, which on the city's clock would fall hours after Canada Post's instant.
  Straightship's rows are another: its page states UTC, and on a record a Straightship station
  scanned, the rows Straightship's map knows are read as UTC. On Ontario's clock its round's
  address problems would fall after midnight.
- iMile's rows on the line to Germany come without a place, on Beijing's clock: on Germany's, each
  came seven hours after iMile's own scan. A record is iMile's when a row says in iMile's words
  that the order arrived at a centre, in 【】, or names iMile as the last mile.
- A record keeps YSD's number in its invoice field and the delivery network's in its tracking
  number. Once the delivery network's number has taken over, the tracker can still find a record
  by YSD's number without naming it anywhere: a lone record then answers it, unless its tracking
  number is another YSD number.
- On the line to the United States the tracking number is USPS's or SpeedX's, which that carrier's
  own rule claims whole, so the result names the carrier with it. On the line to Germany it is
  iMile's, in a layout other carriers share, so the result names iMile only on a record with one of
  iMile's rows. The Canadian network is not named.
- A partner such as YanWen, iMile or SpeedX writes the last-mile number after its own site and
  telephone. Such a row reads "Last mile, tracking number …" for any partner, as the line's own
  does, and keeps the stage of the scan before it. [identity.ts](identity.ts) matches it to a row
  stored with the site and telephone.
- [status.ts](status.ts) maps the line's own English rows and the Canadian network's, such as
  "Out of Delivery". Straightship's rows, town and province in brackets included, go through
  [Straightship's map](../straightship/status.ts), except its record of the shipper's data and
  its first scan in Canada: they come after the line's own pickup in China, so they stay in
  transit. USPS's rows go through the shared rules. Kind codes follow no one scheme and decide
  nothing.
- The record's product name is the service name. The tracker also finds a parcel by the
  shipper's reference.

## Limitations

No weight, and no delivery estimate but the hour a Straightship round names. The tracking page
shows the recipient's name; the interface the adapter reads does not.

## Numbers

Numbers are YSD, nine digits and YQ, the suffix the Hualei platform's tenants add. YSD Post's
tracker answers that shape for a tracking directory's sample, and no other carrier's numbers take
it, so a high rule claims it. The sample and its source are in [`numbers.json`](numbers.json).

## Links

The tracking page is plain HTTP on a bare address, so its links use plain HTTP, and the weekly
canary lists the carrier instead of probing it.

## Testing

`YSD_POST_TRACKING_NUMBER=… YSD_POST_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/ysd-post`
