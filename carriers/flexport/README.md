# Flexport

Flexport parcels use enabled universal providers. There is no dedicated adapter.

Flexport is a freight forwarder and customs broker headquartered in San Francisco, booking ocean, air and trucking freight under its own shipment numbers. TrackingMore lists it as Flexport, with its site, www.flexport.com.

## Numbers

Its tracking page asks for a Flexport shipment id, FLEX- and digits or the digits alone, so there is no rule.

## Why there is no adapter

Its tracking page looks up a shipment id at `/shipments/<id>/tracking_link` on app.flexport.com and redirects to the link it returns, but no public page shows one of its shipment ids, so no reply with a shipment has been seen.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
