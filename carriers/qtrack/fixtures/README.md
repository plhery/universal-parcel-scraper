Replies of QTrack's tracking API:

- `delivered.json`: a synthetic shipment in the shape of a live reply: the number, a status code,
  and the history newest first, each event a clock with its offset, a message, a location and a
  status code. Its number, clocks, messages and locations are invented.
- `not-found.json`: the API's live reply, with HTTP 400, for an invented number.
