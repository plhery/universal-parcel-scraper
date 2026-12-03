# Karibu Parcels fixtures

Replies of the tracking form's `karibuparcels.com/api/track-parcel?tracking_id=<number>` lookup.

- `found.json`: synthetic, in the shape the form's script reads, with an invented number, phone, towns and
  times.
- `not-found.json`: the HTTP 404 reply for a number the tracker does not hold.
