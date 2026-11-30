# Fixtures

- `search-archived.json`: the `GetShipments` reply archived for the public iHerb house number in
  [`numbers.json`](../numbers.json), as served, with the customer's and consignee's ids emptied
  and the shipment's `SecurityKey` replaced by a synthetic one.
- `search.json`: synthetic, a search listing one shipment at its Created milestone, in the
  archived reply's shape.
- `shipment-in-transit.json`: synthetic, the `GetShipment` details of that shipment, arrived in
  Israel with an early customs release among its events and a delivery estimate.
- `shipment-delivered.json`: synthetic, the same shipment with every milestone done.
- `search-not-found.json`: synthetic, the search's empty answer without a CAPTCHA.
- `search-captcha.json`: synthetic, the search asking for its image CAPTCHA.

The synthetic house number, ids, keys, places, clocks and weights are invented.
