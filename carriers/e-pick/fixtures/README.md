# E-Pick fixtures

Replies of the tracking page's `api/orders/tracking/<number>` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the summary's stage,
  sentence and partner link, and each event's code, time, delivery window, remarks, receiver, map point and
  partner code. The receiver, the remark and the map point are placeholders.
- `not-found.json`: the tracker's reply for `ZZ0000000001`, an invented number.
