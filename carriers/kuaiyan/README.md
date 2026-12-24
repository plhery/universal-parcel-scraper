# Kuaiyan International Logistics

Kuaiyan International Logistics (快雁, 快雁国际物流) is a Xiamen forwarder selling international express, Hong Kong Post and other postal lines. Its site is fjxmky56.com.

## How it works

Its tracker at `yygyl.kingtrans.net` is a tenant of the Kingtrans (金创) forwarder platform, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.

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

Set `KUAIYAN_TRACKING_NUMBER` (and `KUAIYAN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/kuaiyan`.
