# La Nuova Posta fixtures

Replies of the tracking page's `getTrackingInfo` call.

- `found.json`: synthetic, in the layout the tracking page's script reads: the item's title, its scans (time,
  text, place and the office that took it in), its status and the office holding it for collection.
- `not-found.json`: the tracker's reply for `1000010000001`, an invented number of the shape it accepts.
