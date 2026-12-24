# Big Smart fixtures

Replies of the tracking page's `api.bigsmart.mx/api/web-tracking/{number}` call.

- `found.json`: synthetic, in the layout of archived replies and of the fields the tracking page's script reads, with
  a synthetic recipient's name, street and phone, which the parser must not read.
- `not-found.json`: the HTTP 404 body for an invented number.
