# Fixtures

The replies are `getTrackInfo`'s JSON for one number, as the adapter asks it.

- `found.json` is synthetic, in the layout of the track API example AAF publishes on its site: an order flown
  from Shenzhen to the United States and delivered there, with a duplicated row, rows whose place is the
  tracker's 国内地点 ("a place in China") and a row of type 2, a step the tracker expects. Numbers, ids and clocks
  are invented. No AAF order has been seen found.
- `not-found.json` is the lookup's live answer for an invented number, which holds no number.
