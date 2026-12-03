# Envíopack Argentina fixtures

Replies of `api.enviopack.com/tracking/<number>`, which the tracking page reads.

- `found.json`: synthetic, in the layout of the fields the tracking pages' scripts read: the number, the
  courier, the destination town and province, the delivery mode and estimate, and the scans' day, minute
  and message.
- `not-found.json`: the API's HTTP 404 reply for `EPZZ00000001`, an invented number.
