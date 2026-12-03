# BlueSky Parcel fixtures

Replies of the tracking page's `/tracking/<number>/poll` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the found flag, the scans'
  time, place, words and status code, and the carrier's word on the delivery.
- `not-found.json`: the tracker's ready reply for `BSZZ0000000001`, an invented number.
- `pending.json`: the tracker's reply while it is still looking a number up.

The tests build the tracking page itself around its `data-page` props, in the layout the site serves.
