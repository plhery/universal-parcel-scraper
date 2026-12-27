# Xinghe Freight

Tracks shipments of Xinghe Freight, 星和货运 (广州星和货运代理有限公司, Guangzhou Xinghe Freight
Forwarding), a Guangzhou forwarder whose site is xinghe-express.cn. Universal providers name it GZXH.

## How it works

The site's tracking form opens `trackIndex.htm?documentCode=` on the Hualei (华磊) tracker at
`134.175.243.207:8082`, over plain HTTP. That is [GZYL's](../gzyl/README.md) tenant, so the
adapter is GZYL's with this carrier's id: the same requests, steps and not-found answer
([hualei.ts](../gzyl/hualei.ts)).

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

## Notes

- The tracker writes GZYL's own wordings for a GZXH waybill and, on the postal line, the Hong
  Kong processing centre's acceptance with its city in brackets; universal providers relay the
  same rows. GZYL's status map reads them, and its splitting of a town or city written after a
  wording gives the place.
- GZYL's rows written ahead, and the delivery row its script ends in, are held back here too, as
  is every row written with the script but the order's registration, and a universal provider's
  copies of them. The registration shows once its clock has passed.
- A not-found leaves the enabled universal providers to answer.

## Limitations

HTTP recognition does not ask it.

## Numbers

No public source shows a whole Xinghe Freight number. A parcel a universal provider files under
GZXH has `GZXH`, ten digits and `YQ`, the layout of forwarders on the Hualei platform, which
open their waybills with their own code; the corpus holds a made-up number in that shape. `GZXH`
is the company's code, the one universal providers file it under, so the rule names Xinghe
Freight with high confidence. Every Xinghe waybill ends with `YQ`, so one typed with a slip in
its letters, as `Y`, `YT` or `YQWQ` for `YQ`, `GXH` for `GZXH` or `GZXH` typed twice, is read with its letters right
([`letterSlips.ts`](../../core/detection/letterSlips.ts)).

Readers also type one digit too few or too many. The tracker never holds such a number, so the
adapter refuses a `GZXH` waybill without exactly ten digits before asking. The reader is then told
to check the number instead of waiting for scans that never come. Since `GZXH` is Xinghe's own code,
`xinghe-freight-mistyped` names Xinghe for a waybill one digit short or long, so the refusal reaches
the reader.

## Links

Tracking links open the shared tracker's `trackIndex.htm` with the number as `documentCode`, over
plain HTTP. The weekly canary takes HTTPS only, so it lists the carrier instead of probing it.

The help link is the contact page on xinghe-express.cn, the company's own site, over plain HTTP as
that site serves no HTTPS.

## Testing

Set `XINGHE_FREIGHT_TRACKING_NUMBER` (and `XINGHE_FREIGHT_UNKNOWN_NUMBER` for the not-found
answer) outside the repository and run `npm run test:carriers:live -- carriers/xinghe-freight`.
