# CLA

Tracks shipments on CLA Express (跨境物流公共平台), a cross-border logistics platform from Guangzhou, on its own
tenant of the Hualei (华磊) forwarder platform. Yalong (广州亚龙国际货运代理有限公司, 亚龙速运), a Guangzhou forwarder with
air and sea lines to the Middle East, uses it: the login and waybill query of its site, www.gdylwl.com, open CLA's,
and both sites carry one Chinese site registration. ParcelsApp lists the platform as CLA and Yalong's parcels as YLE.
The client is shared with [GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host
and status map.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at `www.claexpress.com:8082`, as the
   query page of CLA's site asks it, then, when the interface holds no row for the number, one POST of the same
   `documentCode` to the tracking page `trackIndex.htm`, which settles not-found ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

No account, key or browser is needed. The page answers the posted number with the platform's picture check, a sum here,
which the adapter reads as [GZYL's README](../gzyl/README.md) describes.

## Notes

- The tracker writes its rows in Chinese, one with English before it. The adapter shows them in English and places the
  warehouse's, at the airport code `can`, in Guangzhou.
- Those rows are on the platform's Beijing clock. A row in another language is a partner's abroad, whose clock the
  record does not name, so it keeps its wall clock.
- The tracking number the record shows can be the shipper's order number, given as its reference too. It names no
  delivery carrier.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier instead of
  probing it.

## Limitations

- No delivery carrier, delivery estimate or weight.
- A wording the map does not list falls back to the shared wording rules.

## Numbers

Yalong's waybills are YLE and twelve digits. The prefix is the forwarder's code, so the rule has high confidence. YLE,
two letters, ten digits and YQ is another line's number, which [DHLink's](../dhlink/README.md) tracker knows and CLA's
does not. No public CLA number has been found, so the corpus holds a synthetic one.

## Testing

`npm run test:carriers:live -- carriers/cla`, with `CLA_TRACKING_NUMBER` and optionally `CLA_UNKNOWN_NUMBER` set
outside the repository.
