# Pallex Italia fixtures

Replies of the tracking page's `api/tracking/<number>` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the consignment's
  dates, pieces, weight and volume, the delivering depot, and the outcomes newest first with their time,
  description, depot, type, closing flag and note. References, cash on delivery and phones are placeholders.
- `not-found.json`: the tracker's HTTP 500 reply for `IT0000000001`, an invented number.
