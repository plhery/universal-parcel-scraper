# Fixtures

Replies of `POST tms.yxlg.com/ord/order/guest/pod`, the lookup the tracking page at
[www.yxlg.com/track.html](https://www.yxlg.com/track.html) asks.

- `waybill.json` is synthetic: no YXL Logistics number is public. It follows the layout the tracking page's inline
  script reads and draws: `data[]` with `trackNo`, `orderState`, `withStatName`, `destName`, `lastPodDatetime` and
  `podList[]` of `podDatetime`, `podStatName` and `podStatusRemark`, times in epoch milliseconds, with an invented
  number, wordings, places and times. Its destination is written as a country code; the page script does not show how
  the firm writes it.
- `not-found.json` is the live reply for an invented number.
