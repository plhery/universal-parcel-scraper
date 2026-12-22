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

- The platform gives no zone. Yuanhao's rows keep their wall clocks. CSE writes its scans in China on Moscow's
  clock, five hours before Yuanhao's rows of the same minute, and its rows in Russia name no office, so all of
  CSE's are read on Moscow's.
- CSE registers the parcel in Guangzhou under Yuanhao's number and delivers it in Russia. Its rows are read by
  [CSE's map](../cse-russia/README.md), without the details the forwarder joins to them. Yuanhao's own rows, in
  Chinese and Russian, are in `statuses.json`; the kilometres left to the border change with the row.
- The delivery's row names who took the parcel, which becomes `signed_by`.
- CSE is the delivery carrier when the record's `trackurl` is CSE's site, so the hand-off asks CSE for the same
  number.
- The weekly canary probes the tracker page.

## Limitations

- The tracker drops a parcel after some months, while CSE still answers its number.

## Numbers

Archived lookups on Gdeposylka show `YH`, ten digits and `CN`, the shape 17TRACK gives YuanHao Logistics;
the first six digits read as the day it was made. A low rule suggests the carrier, and
CSE after it. `YH`, twelve digits and `CN` are TipTop's, and `YH`, nine digits and `CN` Yanwen's.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `MANZHOULI_YUANHAO_TRACKING_NUMBER` (and `MANZHOULI_YUANHAO_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/manzhouli-yuanhao`.
