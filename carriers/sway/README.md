# Sway

Tracks U.S. deliveries from Sway, formerly Returnmates. The current tracker
also serves older Swyft shipments with U.S. destinations.

## Retrieval

The public page reads `/api/tracking/<number>`. The reply must name the same
shipment. A JSON `null` with HTTP 404 is the tracker's not-found response.

Scan times keep the offsets in the reply. The current status can carry a more
recent update than the scan list. The delivery address, its country and the
shop's name are read. The shop's address, delivery photos and actions that
change a delivery are not.

## Numbers

Select Sway explicitly or open its tracking link. The request and the tracking
link restore the lowercase form of older Swyft IDs and the hyphen in the form's
`SWY-` number format.

## Testing

`SWAY_TRACKING_NUMBER=… npm run test:carriers:live -- carriers/sway`
