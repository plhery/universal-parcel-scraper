# DIERA fixtures

Replies of the tracking page's `api/parcel/tracking/info/<number>` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the steps, the current status,
  the loading and unloading towns and planned days, an example address for notices and a notice option.
- `not-found.json`: the tracker's HTTP 400 reply for `DIE0000000001`, an invented number.
