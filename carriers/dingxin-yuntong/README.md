# Dingxin Yuntong

Tracks shipments of Dingxin Yuntong (深圳市鼎信运通国际供应链有限公司), a supply chain firm from Shenzhen. Its site, dingxin.xin, links the tracker.

## How it works

Dingxin Yuntong runs its own tenant of the Hualei (华磊) platform at `193.112.129.164:8082`, which answers over plain
HTTP only. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key or browser is needed. The page answers the posted
number with the platform's picture check, which the adapter reads as [GZYL's
README](../gzyl/README.md) describes.

## Notes

- A record on the line to Germany keeps Dingxin Yuntong's number as its invoice number and DHL's as
  its tracking number, without a channel. The result hands the parcel to DHL under that number when
  DHL's own rule claims it whole.
- The line writes its rows in English with the Chinese in brackets, the forwarder in Chinese alone.
  The adapter shows both in English.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- DHL is the only delivery carrier seen; another line's carrier is not named.
- No delivery estimate or weight.

## Numbers

Its numbers are `FF`, eight digits, `A` and four digits. No public page shows one, so the corpus
holds a made-up one. The rule is low; recognition asks the tracker, which files the parcel when it
knows it.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`.

## Testing

Set `DINGXIN_YUNTONG_TRACKING_NUMBER` (and `DINGXIN_YUNTONG_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/dingxin-yuntong`.
