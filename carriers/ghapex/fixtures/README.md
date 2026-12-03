# Ghapex fixtures

Replies of `stagingprime.ghapex.com/api/ghp/track/<reference>`, the service the tracking page at
[ghapex.com/public-tracking](https://ghapex.com/public-tracking) asks.

- `found.json`: synthetic, in the layout the page's script
  ([index-CQ2ha50U.js](https://ghapex.com/assets/index-CQ2ha50U.js)) reads: `data` with the order's reference, status,
  sender and receiver, and its logs, each an event, the staff member who wrote it and a time in seconds. No public
  reference is known, so its names, phone, place and times are made up.
- `not-found.json`: the tracker's HTTP 404 reply for `GHX00000000017`, an invented reference, its request id zeroed.
