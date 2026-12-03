# Yunant fixtures

Replies of the tracking page's `POST /api/track` call.

- `found.json`: synthetic, in the layout the tracking page's script reads, with a public USPS sample
  from [tracking_number_data](https://github.com/jkeen/tracking_number_data/blob/main/couriers/usps.json)
  as the last-mile number.
- `not-found.json`: the tracker's reply for `YT2621200705470145`, a YunExpress number posted
  [on Reddit](https://www.reddit.com/r/AirReps/comments/1vfhh53/please_help_yunexpress_alibaba_tracking_stuck_on/).
