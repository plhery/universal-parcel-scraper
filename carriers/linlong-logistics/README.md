# Linlong Logistics

Linlong Logistics (琳龙国际物流, 厦门琳龙物流有限公司) is a Xiamen forwarder of international express and freight from
Fujian, whose site is cnllexp.com. Its site links its Kingtrans K5 system on `k5.cnllexp.com:9696`, whose public tracker
this adapter reads.

## How it works

Its tracker at `k5.cnllexp.com:9696` is a self-hosted install of the Kingtrans (金创) forwarder platform, served over plain
HTTP only, read by the shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- The site's own search box searches its articles, not waybills.
- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- No Linlong Logistics parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `LINLONG_LOGISTICS_TRACKING_NUMBER` (and `LINLONG_LOGISTICS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/linlong-logistics`.
