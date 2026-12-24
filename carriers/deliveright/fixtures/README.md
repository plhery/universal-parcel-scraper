# Deliveright fixtures

Replies of the tracking page's `/api/track` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads, with an invented
  customer, driver and shop, their contacts, which the parser must not read, and an event type the page hides.
- `not-found.json`: synthetic, in the layout of the HTTP 404 the tracker answers an invented id with, its error text
  replaced.
