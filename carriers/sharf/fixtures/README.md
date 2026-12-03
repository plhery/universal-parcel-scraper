# Sharf fixtures

Replies of the tracking page's `consultGuide` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the order with its guide
  number, creation time, contacts and addresses, the workflow states with their codes, dates, hours and photos,
  the incident rows and the delivery estimate. The contacts, addresses and photos are placeholders.
- `not-found.json`: the tracker's reply, with HTTP 404, for `SHZZ00000001`, an invented guide.
