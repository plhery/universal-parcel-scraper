# Courier Express Malta fixtures

Replies of the Onro tracker's `/api/v1/customer/order/track` call.

- `found.json`: synthetic, in the layout of the fields the tracker's script reads: the order's codes, type, status and
  status wording by language, the driver, pickup and drop-off with their contacts and proofs (left empty), and the
  events' wording by language and time.
- `not-found.json`: the tracker's HTTP 400 reply for the order code `CEM0000000001`, an invented number.
