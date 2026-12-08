# Manzhouli Yuanhao

Manzhouli Yuanhao (元昊经贸, 满洲里元昊经贸有限责任公司) is a trading company in Manzhouli, Inner Mongolia. Its site, mzlyuanhao.com, links this tracker.

## How it works

Its tracker at `yuanhao.kingtrans.cn` is a tenant of the Kingtrans (金创) forwarder platform, over HTTPS, read by the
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

- No Manzhouli Yuanhao parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names no delivery carrier.

## Numbers

No public page shows one of its numbers. [17TRACK](https://t.17track.net/en)'s number detection gives
`YH`, ten digits and `CN` to YuanHao Logistics, as it gives `YH`, twelve digits and `CN` to TipTop and
`YH`, nine digits and `CN` to Yanwen, so a low rule suggests the carrier for that shape and recognition
asks its tracker. The rule rests on 17TRACK's choice, not on a parcel seen found.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `MANZHOULI_YUANHAO_TRACKING_NUMBER` (and `MANZHOULI_YUANHAO_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/manzhouli-yuanhao`.
