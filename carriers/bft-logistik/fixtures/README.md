# BFT Logistik fixtures

Replies of the tracking page's `orders/anonymous/<shipment id>` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the shipment id and
  status, the sender's and recipient's details, the delivery message, and the packages with their scans' time,
  comments, photos, signatures and coordinates.
- `not-found.txt`: the tracker's HTTP 404 body for `ZZ00000001`, an invented shipment id.
