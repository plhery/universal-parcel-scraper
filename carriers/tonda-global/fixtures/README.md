# Fixtures

Replies of `POST api.tarrive.com/track/Track/QueryTrack`, the lookup the tracking page at
[www.tarrive.com/track](https://www.tarrive.com/track) asks.

- `waybill.json` is synthetic: no Tonda Global number is public. It follows the layout the tracking
  page's script reads and draws, `data[]` with `shipperHawbCode`, `consigneeCountryCode` and
  `items[]` of `trackTime` and `trackContent`, with an invented waybill, wordings and clocks.
- `not-found.json` is the live reply for an invented number.
