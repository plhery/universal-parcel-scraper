# Fixtures

The replies are `Service.ashx`'s JSONP for one number, as the adapter asks it.

- `delivered.txt` and `delivered-chinese.txt` are the whole replies for the two public samples of
  [numbers.json](../numbers.json), with the shop's order reference replaced. Both went to the
  United States, one with USPS's own words and one with a Chinese carrier's.
- `planned.txt` is synthetic, in the shape of a live reply: a made-up parcel to Poland, whose rows
  after the warehouse's departure are the tracker's plan.
- `not-found.txt` is the tracker's answer for a number it does not know.
