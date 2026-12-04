Replies of Spectran's `GET tracking.shipspectran.com/api/track?ref=<number>`. `not-found.json` is the
live answer for an invented number, which the page shows as "No shipment found". No Spectran shipment
is public, so `delivered-synthetic.json` is invented in the layout the tracking page's script
(`login.js` and `common.js`) reads: `proNbr`, `status` (`delivered`, `in_transit`, `no_pod`),
`pickupDate`, `service`, `deliveredAt`, `scheduledDelivery` and the origin and destination cities and states.
