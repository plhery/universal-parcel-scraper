# Fixtures

Replies of `POST oms.sumxpress.com/api/v1/query-tracking2`, the lookup the query page at
[oms.sumxpress.com/#/query](https://oms.sumxpress.com/#/query) asks.

- `order.json` is synthetic: no Sumxpress number is public. It follows the layout the page's scripts,
  [tbx-tracking.cdddfc6b.js](https://oms.sumxpress.com/assets/tbx-tracking.cdddfc6b.js) and
  [TrackInfo.a4cb18c4.js](https://oms.sumxpress.com/assets/TrackInfo.a4cb18c4.js), send and draw: `data[]` with
  `orderNo`, `customerOrderNo`, `trackNo`, `collectNo`, `state`, `updatedAt` and `tbxTrackingRecord[]` of `state`,
  `action`, `location`, `operatedAt` and `remark`, with an invented order, references, wordings, places and times. Its
  times are written with an offset; the scripts do not show how the system writes them.
- `not-found.json` is the live reply for an invented number.
