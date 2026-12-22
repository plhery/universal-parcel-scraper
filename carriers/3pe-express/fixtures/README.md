# 3PE Express fixtures

Replies of the tracking page's `searchByOrgBillNo` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script and 3PE's ERP read, with a public
  USPS sample as the last-mile number.
- `in-transit.json`: the tracker's reply for `1ST18901316934`, the example on
  [ParcelPanel's 3PE Express page](https://www.cwill.com/carriers/3peex/), without its empty fields and with two of the
  rows the full list repeats.
- `not-found.json`: the tracker's reply for `3PE0109316662070`, the sample number on
  [TrackShip's 3PE Express page](https://trackship.com/shipping-provider/3pe-express/).
