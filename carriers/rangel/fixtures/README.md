# Rangel fixtures

Replies of the tracking page's `GetShippingDetailShortInfo` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the shipment's number, ids,
  state, delivered step and history rows (state, time and platform). Its number is invented and its names are empty.
- `not-found.json`: the tracker's reply for `ZZ0000000001`, an invented number: the same layout, empty.
