# Runbai International Logistics

Tracks parcels of Runbai International Logistics (润百国际物流), a Shenzhen forwarder, on its postal
line to Brazil (巴西邮路小包), which posts them with China Post under a registered number.

## How it works

Runbai's own tenant of the Hualei (华磊) platform answers at `rb.hlsz56.com:8082`, over plain HTTP,
the tracker the firm's old site linked. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts))
with this carrier's host, row reading, clocks and status map:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker finds a parcel by the shipper's reference or by the China Post number. Recognition asks
the same lookup.

## Notes

- The record's tracking number is China Post's registered number; the adapter returns it as the
  parcel's canonical number. The record names no channel, so no delivery partner is named.
- The line copies China Post's and Correios's scans. China Post's acceptance names the courier and
  his phone, and that clause is cut. Correios's rows come with their page's comments, its request for
  the recipient's tax document and the route of a transfer, which are cut; the status keeps the
  sentence or deadline after it. GBK loses ç, ã, â and õ to question marks, and the adapter puts them
  back in the words Correios uses.
- Runbai's own rows and China Post's in China, and Correios's copies of the posting in China, which
  have no place, are read on Beijing's clock. The destination post's rows, placed in Latin letters or
  worded as China Post words its scans abroad, keep their wall clock.
- China Post's dispatch from an office of exchange abroad to China ("离开境外出口互换局(尚未抵达中国邮政)")
  is the parcel going back on this export line, and the rows after it are the way back.
- A Correios wording the map does not list takes the stage Correios's own map gives it.
- The recipient's name and address come from the interface's consignee fields. The adapter reads the page only
  to settle a number the interface does not know, and then takes the name from its recipient column.

## Limitations

- China Post's rows are shown in Chinese, as the tracker gives them.
- Only the line to Brazil has been seen.

## Numbers

The public sample is the shipper's reference Kuaidi100 gives as the firm's test number: the
shipper's own serial, so detection does not name Runbai. Select the carrier explicitly.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`, over plain
HTTP. The weekly canary takes HTTPS only, so it lists the carrier instead of probing it.

## Testing

`npm run test:carriers:live -- carriers/runbail` tracks the public sample; set
`RUNBAIL_TRACKING_NUMBER` or `RUNBAIL_UNKNOWN_NUMBER` outside the repository to try others.
