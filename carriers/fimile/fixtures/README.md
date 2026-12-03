# FIMILE fixtures

Replies of the tracking page's `/api/website/tracking/query` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the number, whether the
  tracker holds it, the kind of shipment and the events' type, time, place, status code, own text and failure reason.
- `not-found.json`: the tracker's reply for `FMZZ00000001`, an invented number.
