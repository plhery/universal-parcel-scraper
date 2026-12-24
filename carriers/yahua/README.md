# Yahua International

Yahua International (亚华国际, 佛山市亚华国际货运代理有限公司) is a Foshan forwarder working from Guangzhou, selling
express through DHL, UPS, FedEx and TNT, lines abroad and postal small parcels. Its site, fsyahua.com, links its tracker.

## How it works

Its tracker at `fsyahua.kingtrans.cn` is a tenant of the Kingtrans (金创) forwarder platform, over HTTPS, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.
- The weekly canary probes the tracker page.

## Limitations

- No Yahua International parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `YAHUA_TRACKING_NUMBER` (and `YAHUA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/yahua`.
