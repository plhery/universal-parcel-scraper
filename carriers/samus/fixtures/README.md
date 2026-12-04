# SAMUS fixtures

Replies of the tracking page's `websiteDetails` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the parcel's numbers, its
  current status code and its steps' codes and times. Code 3 is not in the page's status table, so the page hides it.
- `not-found.json`: the tracker's reply for `LT000000000LT`, an invented number.
