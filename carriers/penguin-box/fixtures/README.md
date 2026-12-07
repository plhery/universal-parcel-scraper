# Penguin Box fixtures

Replies of the tracking page's `api/trace` call.

- `found.json`: synthetic, in the layout the tracking page's script reads: the shipment ID, its states oldest first
  (a title, its time and an extension's added minutes) and the terms for extending the reservation.
- `picked-up.json` and `cancelled.json`: the tracker's replies for `83168` and `72184`, the shipment IDs Penguin
  Box's iOS app shows in its App Store screenshots, one collected from its box and one cancelled.
- `not-found.json`: the tracker's HTTP 404 reply for `ZZ00000001`, an invented ID.
- `not-found-empty.json`: the tracker's HTTP 200 reply for `999999999`, an invented ID: the ID back with no states,
  which the page shows as not found.
