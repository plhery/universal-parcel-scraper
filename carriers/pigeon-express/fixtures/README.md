# Pigeon Express fixtures

Replies of the tracking page's `/track` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the shipment's reference,
  expected delivery date and history, each event with its status code, name, date, place and office. The codes and
  the names the API documentation gives are Pigeon Express's; the other names are made up.
- `not-found.json`: the tracker's reply for `400000000001`, an invented number.
