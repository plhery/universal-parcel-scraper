# Fixtures

Replies of `GET chintongex.com/api/mer/goodsInfo/trackingNumber`, the lookup the tracking page at
[chintongex.com/#/track](https://chintongex.com/#/track) asks.

- `waybill.json` is synthetic: no Qiantong number is public. It follows the layout the page's script,
  [Track-BaPQ3ULT.js](https://chintongex.com/assets/Track-BaPQ3ULT.js), reads and draws: `body[]` with
  `orderNumber`, `origin`, `destCountry`, `status`, `getDayDiff` and `hkunitedflyExpressDetailTableList[]` of
  `statusTime`, `statusLocation` and `statusInfo`, with an invented waybill, wordings, places and clocks. Its origin and destination are written as country
  codes; the page script does not show how the firm writes them.
- `not-found.json` is the live reply for an invented number.
