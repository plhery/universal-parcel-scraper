# Maple Logistics fixtures

- `found.rsc`: the `checkHistory` action's reply for the first sample on
  [TrackShip's Maple Logistics page](https://trackship.com/shipping-provider/maple-logistics-express/), a delivered
  parcel.
- `unknown.rsc`: synthetic, the shape of the reply for a number the tracker does not hold: row 0 points to an
  error row with a digest.
- `page.html`: the public tracking page at `www.25431010.tw/tracking`, which loads the chunks.
- `view-chunk.js`: the page's chunk that builds its server action references with `createServerReference`.
