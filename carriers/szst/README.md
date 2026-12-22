# SZST

Tracks shipments of SZST (深圳市四正顺途国际物流有限公司, Sizheng Shuntu), a Shenzhen forwarder whose
waybills are SZST, ten digits and CN, on its line to Germany with DHL.

## How it works

The "轨迹查询" (tracking) link of szstqy.cn opens a tracker at `111.230.100.99:8082`, a tenant of the
Hualei (华磊) platform whose login page carries the firm's name. The site links it by its address
over plain HTTP, and so does the adapter. It is the platform's adapter
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host, rows and status map:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup: a row says SZST holds the number.

## Notes

- The line copies DHL's scans in Germany without DHL's number, so the record has no hand-off.
- The tracker writes most scans twice: once as written, once after the partner's kind of event, as
  `InTransit,` or `Delivered`, or without a comma. The kind goes and each scan is read once.
- The line-haul's rows give its role, "Linehaul Agent", as their place; the adapter drops it.
- Every row is on the platform's Beijing clock, DHL's copies too: the platform wrote DHL's scans
  hours before their clocks would come round in Germany.
- The sender's, account and reference fields are never read.

## Limitations

- The product name is shown as the tracker writes it.
- DHL's rows carry no place.

## Numbers

ParcelPanel's sample is SZST, ten digits and CN, and the tracker answers it. It is one sample, so
the rule is low; recognition asks the tracker, which files the parcel when it knows it.

## Links

The search link is the Hualei tracker the site links by its address, over plain HTTP as it serves no
HTTPS. The contact page on www.szstqy.cn answers phones with an error page, so there is no help link.

## Testing

`npm run test:carriers:live -- carriers/szst` tracks the public sample, or the number in
`SZST_TRACKING_NUMBER`, and checks that an unused number, or the one in `SZST_UNKNOWN_NUMBER`,
reads as not found.
