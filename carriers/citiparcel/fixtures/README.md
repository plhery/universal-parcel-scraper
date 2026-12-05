# Fixtures

The replies are the JSON the tracker's `GET /prod-api/api/aiProvides/getTrackByTrackNoNumberList` answers for one
number, as the adapter asks it.

- `found.json` is synthetic, in the layout the tracking page's script reads: a shipment to the United States with
  its rows out of order, one repeated and one with a `content` beside its `info`. Numbers, places and clocks are
  invented. No shipment on the tracker has been seen found.
- `not-found.json` is the tracker's live answer for an invented number.
