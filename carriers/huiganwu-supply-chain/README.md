# Huiganwu Supply Chain

Huiganwu Supply Chain (汇赣武, 南昌汇赣武供应链有限公司) is a Nanchang supply chain firm. Its site, nchuiganwu.com, links this tracker.

## How it works

Its tracker at `fjq.kingtrans.net` is a tenant of the Kingtrans (金创) forwarder platform, which answers over plain HTTP only, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know. That answer takes some
twenty seconds, where a known waybill's comes at once, so the first read gets thirty: a shorter one would call an
unknown waybill an unreachable tracker.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. Its own rows and
  USPS's, which follow in USPS's words, are staged by [status.ts](status.ts); a row neither it nor the
  shared wording rules read has no stage. USPS's acceptance comes after the line has moved the parcel,
  so it is a step on the way.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the
  carrier instead of probing it.

## Limitations

- Few parcels have been seen, all with the platform's usual layout, so wordings the shared rules do not read may
  remain.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

Its waybills are EYT, ten digits and HGW, the forwarder's initials, which detection reads as Huiganwu's at high
confidence. Other forwarders' numbers on the same line to the United States end in other letters, as the ones in HZ
that [DHLink](../dhlink/README.md) knows, so EYT alone names nobody. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `HUIGANWU_SUPPLY_CHAIN_TRACKING_NUMBER` (and `HUIGANWU_SUPPLY_CHAIN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/huiganwu-supply-chain`.
