# SYD Express

SYD Express (速邮达物流, 深圳市速邮达物流有限公司) is a Shenzhen forwarder selling postal small-parcel
lines and express services. Its site is suyd56.com. [Suyoda](../suyoda/README.md) on suyoda.cn, a
different company, has the same Chinese name, so a provider writing only 速邮达 names neither.

## How it works

Its tracker at sud.kingtrans.cn is a tenant of the Kingtrans (金创) forwarder platform, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with SYD's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record.
   No account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know. The
record request without the session answers an empty record, a schema failure rather than a missing
parcel. A number the record holds as the changed or partner number is followed to the waybill,
which the result gives as the canonical number.

## Notes

- The record names the line, kept as the service name, and the destination country. The customer's
  reference, the weight and the piece count are not kept.
- Rows keep their wall clocks with no instant, as the platform gives no zone; a consumer dates them
  by their place.
- Rows are staged by the shared wording rules. A row they do not read has no stage.

## Limitations

- The found record is read as the platform's layout, which other tenants show: no SYD parcel has
  been seen found, and SYD's own wordings have not been seen. The live check covers the two
  requests and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

Most of its products carry a partner's number, and no public page shows an SYD number, so there is
no rule and detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name. The tests use made-up numbers.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

`SYD_TRACKING_NUMBER=… SYD_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/syd`
