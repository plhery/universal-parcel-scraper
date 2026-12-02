# Chitu International

Tracks shipments of Chitu International (赤兔国际, 义乌赤兔国际物流有限公司), a forwarder from Yiwu. Its site, chitugj.com, has no
tracker of its own: its tracking page relays the Hualei server of [Bright East International](../hdgj/README.md) (皓东国际, HDGJ),
and its client sign-in posts to the same server. Bright East International's public sample comes back through that page with the
same scans as from the server.

## How it works

The adapter reads Bright East International's tenant of the Hualei (华磊) platform at `134.175.244.145:8082`, which answers
over plain HTTP only, with the platform's reader ([hualei.ts](../gzyl/hualei.ts)) and HDGJ's tenant settings:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No Chitu parcel has been seen. Its records are HDGJ's, so they are staged, split and clocked as HDGJ's are; only the
  carrier and the provider's name differ.
- A number Chitu holds that is not in HDGJ's system gets HDGJ's not-found.
- The tracker serves no HTTPS, so the weekly canary lists the carrier instead of probing it.

## Limitations

- No number shape of Chitu's own is known.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the corpus
holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name.

## Links

The carrier claims no links: a link to the server's `trackIndex.htm` stays HDGJ's.

## Testing

Set `CHITU_INTERNATIONAL_TRACKING_NUMBER` (and `CHITU_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/chitu-international`.
