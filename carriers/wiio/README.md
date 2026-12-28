# Wiio

Tracks parcels of Wiio, formerly Sumai, a Hangzhou dropshipping platform, on the tracker of its
own line, PD Express (蓬达, Hangzhou Pengda Technology), a tenant of the Hualei (华磊) forwarder
platform. PD Express hands parcels to the destination's carriers. The client is shared with
[GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host,
clocks and status map.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `www.hzpdex.com:8082`, then, when the interface holds no row for the number, one POST of the
   same `documentCode` to the tracking page `trackIndex.htm`, which settles not-found
   ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only. No account, key or browser is needed. The page answers the
posted number with the platform's picture check, which the adapter reads as [GZYL's
README](../gzyl/README.md) describes.

## Notes

- The line's own rows come to the second. Up to the flight's departure they are on the platform's
  Beijing clock and are read on it; after it they carry the local clock of the place abroad and stay
  `local_time`, as the delivery carrier's own tracker gives the same scans under the same digits.
  The rows it copies from the airline and the delivery carrier come to the minute on their own
  clocks and stay `local_time` too: on Beijing time, a delivery in the United Kingdom at 13:20 would
  fall before six in the morning there.
- J&T Express Germany's rows, in German, are the exception among them: like the other lines' copies
  ([copies.ts](../j-and-t-de/copies.ts)), they stand an hour behind UTC. A depot is named by its
  code, so its place is the town its rows name, and a parcel back at the depot is read by the scan
  before it, as a missed round after a round.
- A place in brackets that opens a row (`【Langenhagen,DE】`) goes from its words, and is the row's
  place when the record gives none. The scan written twice in one second, as "In transit" and as
  "Shipment in transit. Thanks for your waiting.", counts once.
- Once the delivery carrier has the parcel, the record's tracking number is that carrier's. It
  is returned as `delivery_tracking_number`, without a delivery carrier: the record names no
  channel.
- The record's product name is the service name.

## Limitations

Rows the status map does not list are staged from their wording by the shared language rules. A
platform row that falls on a whole minute reads as a wall clock.

## Numbers

A store owner's post shows ZLX, two letters, ten digits and two letters, and PD Express's tracker
answers it. It is one sample, so the rule is low, and recognition asks the tracker.

17TRACK names PD Express `PD`, one of the catalog's names for it, and files numbers of PD and
twelve digits under it, which PD Express's tracker also answers. No public page shows one, so
`wiio-2` is low as well.

## Links

The tracker is HTTP only, so the catalog opens Wiio's site. A tracker link opens the number from
its `documentCode` parameter.

## Testing

`npm run test:carriers:live -- carriers/wiio`, with `WIIO_TRACKING_NUMBER` and optionally
`WIIO_UNKNOWN_NUMBER` set outside the repository.
