# Guangzhou Hongshitong

Guangzhou Hongshitong (广州宏世通, 广州市宏世通国际物流有限公司) is a Guangzhou forwarder. The member sign-in form on its site, gzhst56.com, posts to this tracker's server. It is not [HST Express](../hst-express/README.md), the Shenzhen forwarder of the same short name on its own Kingtrans tenant.

## How it works

Its tracker at `gzhst.kingtrans.net` is a tenant of the Kingtrans (金创) forwarder platform, over HTTPS, read by the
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

- No Guangzhou Hongshitong parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `GUANGZHOU_HONGSHITONG_TRACKING_NUMBER` (and `GUANGZHOU_HONGSHITONG_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/guangzhou-hongshitong`.
