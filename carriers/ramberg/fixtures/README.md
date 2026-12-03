# Ramberg fixtures

Replies of the tracking page's `tracking.php` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads and of the tracker's
  replies: the numbers asked for, the error, the sender and recipient, the order's details, the delivery
  receipt, the expected delivery, the proof-of-delivery links and the scans' date, time and text.
- `not-found.json`: the tracker's reply for the waybill number `99000001`, an invented number.
- `not-found-kolli.json`: the tracker's reply for the parcel number `370999999999999999`, an invented SSCC.
