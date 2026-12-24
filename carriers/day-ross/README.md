# Day & Ross

Tracks shipments in the current order system through the API used by the public tracker.
The public Sitecore origin at `prod-dayross.azurewebsites.net/track-shipments` renders the
tracker and issues a fresh anonymous bearer token. The adapter reads that configuration at
runtime; it stores no token and keeps it out of errors. The main `dayross.com` page has a
Cloudflare challenge, while this public origin serves the same guest configuration over HTTP.

`ManageOrders/TrackOrders` searches the shipment number. Its match must name that whole
number as the shipment number or PRO, and identify exactly one order. The tracker then calls
`ManageOrders/TrackOrderById`: its `probillNumber` parameter takes the internal order ID.
Using the printed PRO there calls the wrong record. The history must confirm both the order
and the requested shipment.

Scan clocks have no offsets and remain local. Vehicle position updates, coordinates and
postcodes are excluded. Driver dispatch alone does not establish that the freight is out for
delivery.

The estimate is the delivery appointment with its hours, else the estimated day. The delivery date,
which the tracker puts first under "Est delivery", is the day of the delivery. `signedBy`, which Day & Ross's shipment page labels "Received
by", is who signed for a delivery. The destination is its town, province and country, as the
tracker shows it: the reply also holds the shipper's and the consignee's names and contacts, the
charges and the freight's dimensions, which the tracker does not show and the adapter does not
read. The weight comes without its unit and is left out.

An empty current-system search does not settle an older-system identifier. Those shipments
remain inconclusive and pass to enabled universal providers. The older `ShippingAPI` routes
and their access requirements remain a separate retrieval path.

Set `DAY_ROSS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/day-ross/adapter.live.test.ts`.
