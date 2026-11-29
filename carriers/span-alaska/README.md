# Span Alaska

Span Alaska shipments use enabled universal providers. There is no dedicated adapter.

Span Alaska, from Auburn, Washington, and part of Matson, consolidates less-than-truckload freight from the lower 48
states to Alaska.

## Numbers

No public page shows one of its numbers, so there is no rule.

## Why there is no adapter

The portal's tracker reads the PRO number from its address and asks
`GET https://portal-api.spanalaska.com/online-ws/shipment/trackingShipment/{pro}`, which answers JSON without a
login or CAPTCHA. The portal and its API refuse a client without a browser User-Agent with HTTP 403. The reply
holds the shipment's header, its milestones (loaded at origin, sailed, arrived, out for delivery, delivered,
each with pieces, place and date) and its event history. A number the carrier does not hold still gets a reply:
its own number as the shipment, status `CarrierView`, no milestone and no event. With no public number to check
a found reply against, there is no adapter.

## Links

`portal.spanalaska.com/tracker?pro=<number>` opens one shipment; the portal also reads `pronum` and `shipmentid`.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
