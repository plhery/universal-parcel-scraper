# Honour Lane Shipping

Honour Lane Shipping publishes [container details](https://tracking.cargolane.net/tracking/ShipmentInfo) through CargoLane. Select the carrier explicitly and enter the container number. Containers can be reused across sailings. The adapter returns the history for that container from the lookup currently served by Honour Lane.

## Retrieval

The adapter loads the same container lookup as the guest page. It checks the exact container in both the container tab and the history map. It reads actual milestone times from `statusTime`, keeping the offsetless clock readings. A milestone without one has not happened: its expected time, `estStatusTime`, makes it a planned step, never a scan, until the cargo is delivered or the empty container is back. The expected time of a milestone that happened is left out.

Full container gate-in is acceptance. Vessel and rail movements stay in transit, including arrival at a terminal at the place of delivery. Empty equipment movements stay visible without changing the cargo stage.

The history's "Delivery Date" row has no time, so the delivery is the bill's `deliveredDate`, which the page shows as "Delivered". Its `estimatedDeliveryDate` ("Estimated Delivery") is the expected day until the cargo is delivered or the empty container is back. The consignee, the town the bill is made out to and the country of that town's port code are read too. All of these belong to a bill, so they are read only when one bill covers one container. A consignee "to order" gives no name. The consignee's own address is an office in another town and is not read.

## Testing

`HONOUR_LANE_SHIPPING_TRACKING_NUMBER=… HONOUR_LANE_SHIPPING_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/honour-lane-shipping`
