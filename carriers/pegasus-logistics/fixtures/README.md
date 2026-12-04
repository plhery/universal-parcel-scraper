# Pegasus Logistics Group fixtures

Replies of the guest page's `api/ShipmentTrackWithoutLogin` call.

- `found.json`: synthetic, in the layout of the fields the guest page's script reads: the waybill, status, shipment,
  scheduled delivery and delivery times, pieces, weights and mode, the notes with their times, and the signer, addresses
  and references, empty.
- `not-found.json`: the tracker's HTTP 400 reply for `73920465`, an invented number.
