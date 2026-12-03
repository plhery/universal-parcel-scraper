# HUB Delivery fixtures

Replies of the tracking page's `GetSearchInfo` call.

- `found.json`: synthetic, in the layout of the record the tracking page's script reads, with the shipper's and
  consignee's names and addresses, references, notes and the signer left out: the number, ship date, scheduled day
  and window, status, completion day and time, last change and piece ids.
- `not-found.json`: the tracker's reply for `HUBZZ0000001`, an invented number.
