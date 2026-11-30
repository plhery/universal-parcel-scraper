# Tengyun International

Tracks shipments of Tengyun (许昌腾云供应链服务有限公司, Xuchang Tengyun Supply Chain), a Xuchang
forwarder whose waybills are XCTY and ten digits, on its line to the United States with FedEx.

## How it works

Tengyun's site, tengyunwuliu.com, no longer serves pages; an archived copy of its homepage has a
tracking form posting to `tyhuoyun.top:8082/trackIndex.htm`, a tenant of the Hualei (华磊)
platform. Both host names point at `152.136.18.179`, and the second now gets DNSPod's block page,
so the adapter asks the tracker by its address over plain HTTP. It is the platform's adapter
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host, clocks, repeats and status map:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup: a row says Tengyun holds the number.

## Notes

- The line hands the parcel to FedEx in China. The record's tracking number then is FedEx's, its
  product (`TY-FEDEX`) names FedEx and Tengyun's own number stays in the invoice field. A tracking
  number of another shape than XCTY's is FedEx's, and the parcel goes to FedEx when FedEx's
  detection offers it.
- The tracker copies each FedEx scan twice, in English and in Chinese, at the same clock and place.
  The Chinese copy is read as the English one.
- Tengyun's own rows carry a kind code, or no place as the platform's order row, and are on the
  platform's Beijing clock. They show the English the platform's other tenants give them.
  FedEx's copies, in China, Korea, Japan and the United States, keep their wall clocks.
- FedEx's note that it has the label's data comes after FedEx already carries the parcel, so it
  moves nothing.
- eparcel56.com, which ParcelPanel lists beside Tengyun, is another firm with its own Hualei
  tracker; the adapter does not ask it.
- The recipient's, sender's, signatory's, account and receipt fields are never read.

## Limitations

- FedEx's copies have no instant: the tracker gives their wall clock without its zone.
- A reference stored without its dashes is not found.

## Numbers

ParcelPanel's sample is XCTY and ten digits, and the tracker answers it. It is one sample, so the
rule is low; recognition asks the tracker, which files the parcel when it knows it.

## Links

The tracker answers plain HTTP by its address only, so the catalog opens no carrier page.

## Testing

`npm run test:carriers:live -- carriers/tengyun` tracks the public sample, or the number in
`TENGYUN_TRACKING_NUMBER`, and checks that an unused number, or the one in
`TENGYUN_UNKNOWN_NUMBER`, reads as not found.
