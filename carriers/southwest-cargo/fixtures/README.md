# Southwest Airlines Cargo fixtures

Replies of the API the tracking page asks, `cargoapi.swab2b.com/v1/shipments/<waybill>`.

- `found.json`: synthetic, for the invented waybill 526-00000011, in the layout the tracking page's script reads:
  the waybill, its status, route and step dates, its lots with their statuses, receipts, collections and flights,
  and the shipper, consignee and cargo lines the adapter leaves out.
- `not-found.json`: the HTTP 404 reply for 526-12345675, an invented waybill.
