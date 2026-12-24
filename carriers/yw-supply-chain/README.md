# YW Supply Chain

YW Supply Chain is a Shenzhen forwarder of international express and small parcels that also
stores, drop-ships and runs overseas warehouses for online sellers. Its site is szywgyl.com.

## How it works

Its tracker at `120.79.77.94:8888` is a tenant of the Kingtrans (金创) forwarder platform, which answers over plain HTTP only, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the
  carrier instead of probing it.

## Limitations

- No YW Supply Chain parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `YW_SUPPLY_CHAIN_TRACKING_NUMBER` (and `YW_SUPPLY_CHAIN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/yw-supply-chain`.
