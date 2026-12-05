# Miles Express fixtures

Replies of the tracking page's `/ajax/tracking/searchTrackings` lookup.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the row's
  `exists`, `miles_ref`, latest status name, the shipper's and consignee's countries and the
  milestones with their time, status and country, beside the booking's other references. Names,
  contacts and addresses are left empty.
- `not-found.json`: the lookup's reply for `MXZZ0000000001`, an invented number.
