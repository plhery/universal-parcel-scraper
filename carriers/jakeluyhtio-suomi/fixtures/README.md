# Jakeluyhtiö Suomi fixtures

Replies of the tracking page's `JYS-ack-history-PROD` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: two shipments under one
  number, each with its number, destination, weight in grams, estimated delivery day, other tracking code and its
  steps, newest first, with their time, place and wording in Finnish, English and Swedish.
- `not-found.txt`: the service's HTTP 404 body for `JYSZZ00000001`, an invented number.
