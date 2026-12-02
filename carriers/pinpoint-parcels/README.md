# PinPoint Parcels

PinPoint Parcels parcels use enabled universal providers. There is no dedicated adapter.

PinPoint Parcels is a United Kingdom parcel carrier. Its site is pinpointparcels.co.uk.

## Why there is no adapter

Its tracking page posts the number and a Cloudflare Turnstile token to `/api/v1/web/track`, which refuses a request
without one ("Turnstile verification required"). The delivery photo needs the delivery postcode, posted with the
session token the first reply gives to `/api/v1/web/track/details`. No public page shows a PinPoint Parcels number,
so a found reply has not been seen.

## Links

Its tracker takes the number from a form, not its address, so no link names it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
