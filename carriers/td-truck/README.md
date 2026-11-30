# TD Truck

TD Truck shipments use enabled universal providers. There is no dedicated adapter.

TD Truck is a New Zealand freight carrier. Its tracking site, help.tdtruck.co.nz, follows its consignments.

## Numbers

No public page shows a TD Truck number, so there is no rule.

## Why there is no adapter

The tracking site gets a short-lived bearer token from `/api/v1/tdt-token`, then reads
`public.api.tdtruck.co.nz/freight/tracking/<number>`; neither needs a login. An unknown number gets HTTP 404 with an
empty list. No public number is known to see a found reply.

## Links

The tracking site opens a number from its `/track/<number>` address.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
