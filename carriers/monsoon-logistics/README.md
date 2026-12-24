# Monsoon International Logistics

Monsoon International Logistics (季风国际物流, 深圳市季风国际物流有限公司) is a Shenzhen forwarder. Its site, jifeng-log.com, links this tracker.

## How it works

Its tracker at `jfgjwl.kingtrans.net` is a tenant of the Kingtrans (金创) forwarder platform, over plain HTTP, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.
- Kingtrans's HTTPS certificate for the tracker has expired, so the adapter and the links read it over
  plain HTTP, which answers the same pages, and the weekly canary lists the carrier instead of probing
  it. Pasted HTTPS links still read.

## Limitations

- No Monsoon International Logistics parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `MONSOON_LOGISTICS_TRACKING_NUMBER` (and `MONSOON_LOGISTICS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/monsoon-logistics`.
