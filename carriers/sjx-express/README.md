# SJX International Logistics

SJX International Logistics (顺捷兴, 顺捷兴国际物流) is a Shenzhen forwarder selling international express and air freight. Its site is sjxexpress.com.

## How it works

Its tracker at `sjx.kingtrans.cn` is a tenant of the Kingtrans (金创) forwarder platform, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.
- A row opens with its day, as `9月20日：`; the stage is read from the text after it.

## Limitations

- Only one record has been seen, so the carrier has no wordings of its own.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

Kuaidi100's carrier list gives a test number, which the tracker answers. One number states no layout,
so there is no rule and detection never offers the carrier: parcels reach it by an explicit carrier
or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `SJX_EXPRESS_TRACKING_NUMBER` (and `SJX_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/sjx-express`.
