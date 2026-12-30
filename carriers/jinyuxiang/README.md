# Jin Yu Xiang Logistics

Tracks shipments of Jin Yu Xiang Logistics, 金羽翔 (广州金羽翔货运代理有限公司), a Guangzhou forwarder
for small parcels on lines to the United States and Europe and for China Post's packets, ePacket,
EMS and e-Express. Its site is www.jinyuxiang.cn. 17TRACK lists it as JYX.

## How it works

The site's tracking form and its customers' sign-in open the Hualei (华磊) tracker at
`134.175.243.207:8082`, over plain HTTP. That is [GZYL's](../gzyl/README.md) tenant, so the
adapter is GZYL's with this carrier's id, as [Shenshijie's](../shenshijie/README.md) is: the same
requests, steps and not-found answer ([hualei.ts](../gzyl/hualei.ts)).

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

## Notes

- The tracker writes GZYL's wordings, so GZYL's status map and row splitting read them, and GZYL's
  rows written ahead and scripted delivery row are held back here too, as is every row written
  with the script but the order's registration, and a universal provider's copies of them.
- A not-found leaves the enabled universal providers to answer.

## Limitations

The tracker is GZYL's tenant, so recognition knows any order it holds, GZYL's too; the JYX
waybill is what shows a parcel is Jin Yu Xiang's.

## Numbers

Its waybills read `JYX`, ten digits and `YQ`: the Hualei platform's layout, which puts a tenant's
own code before the digits and `YQ` after them. The tracker names the service of such a
parcel after the code, "JYX Global PD" in English. No public page shows a whole number, so the rule
suggests Jin Yu Xiang with low confidence and recognition asks the tracker, which knows an order
before any of its scans is due. The corpus holds a synthetic one in
[`numbers.json`](numbers.json).

## Links

Tracking links open the shared tracker's `trackIndex.htm` with the number as `documentCode`, over
plain HTTP. The weekly canary takes HTTPS only, so it lists the carrier instead of probing it.
GZYL's links open the same page: a pasted one names Jin Yu Xiang for a number its rule claims.

The help link is the contact page on the company's own site, over plain HTTP as that site serves
no HTTPS.

## Testing

Set `JINYUXIANG_TRACKING_NUMBER` (and `JINYUXIANG_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/jinyuxiang`.
