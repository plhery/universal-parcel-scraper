# SHENGTU

Tracks shipments of SHENGTU (深圳市嘉运晟途跨境供应链有限公司, JYST), a Shenzhen forwarder whose waybills
are ST, ten digits and NB, on its line to the United Kingdom.

## How it works

The "华磊查询" (Hualei lookup) page of shengtu56.com links a tracker at `106.55.154.6:8082`, a tenant
of the Hualei (华磊) platform whose login page carries the firm's name. The site links it by its
address over plain HTTP, and so does the adapter. It is the platform's adapter
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host, rows, clocks and status map:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup: a row says SHENGTU holds the number.

## Notes

- The line copies the last-mile carrier's scans in the United Kingdom without naming the carrier
  or its number, so the record has no hand-off.
- A copied row starts with the platform's Chinese kind, as `在途 - ` (in transit), and can name its
  facility in brackets: the bracket becomes the row's place, and the kind goes before an English
  wording. A Chinese wording keeps its kind, and the map gives it English.
- The line's own rows, those without a place and those at a place in China are on the platform's
  Beijing clock. The rows under 伦敦 (London) keep their wall clocks.
- The sender's, account, invoice and reference fields are never read.

## Limitations

- The rows in the United Kingdom have no instant: the tracker gives their wall clock without its
  zone.
- The product name is shown as the tracker writes it.

## Numbers

ParcelPanel's sample is ST, ten digits and NB, and the tracker answers it. It is one sample, so
the rule is low; recognition asks the tracker, which files the parcel when it knows it.

## Links

The search link is the Hualei tracker the site links by its address, over plain HTTP as it serves no
HTTPS, and the help link the contact page on shengtu56.com.

## Testing

`npm run test:carriers:live -- carriers/shengtu` tracks the public sample, or the number in
`SHENGTU_TRACKING_NUMBER`, and checks that an unused number, or the one in
`SHENGTU_UNKNOWN_NUMBER`, reads as not found.
