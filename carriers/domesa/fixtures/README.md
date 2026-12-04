# Domesa fixtures

Replies of the tracking form's `get-tracking` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the guía, its dates, sender,
  recipient, cities, piece count, weight and status, and its scans' wording, time, office and address.
- `not-found.json`: the tracker's reply for `999999999999`, an invented guía, with the byte order mark and blank
  lines the route writes before its JSON.
