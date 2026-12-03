# Schöni Transport fixtures

Replies of the API the public tracking application asks, `api.schoeni.ch/api/v1/tracktrace/<id>`.

- `found.json`: synthetic, in the layout the application's script reads: the order's status, its history, its legs with
  their places and delivery attempts, its unloading date, and the names, addresses, contacts and references the page
  shows, all invented.
- `not-found.json`: the API's HTTP 404 reply for `99999999`, an invented ID.
