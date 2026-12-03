# Paxy fixtures

Replies of the tracking page's `/tracking/check` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the states' code, time
  (`carrierDate`, else `date`), country and city, the courier's name and logo, and the link to the courier's
  tracking. It holds a repeated state and one the page has no label for.
- `not-found.json`: the tracker's reply for `PXZZ0000000001`, an invented number.
