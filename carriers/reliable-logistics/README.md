# Reliable Logistics

Reliable Logistics parcels use enabled universal providers. There is no dedicated adapter.

Reliable Logistics, in Mississauga, Ontario, ships parcels for online shops through a network of partner
carriers, and clears customs and runs fulfilment for them. Its shipping system, ShipEzee, has a public tracker.

## Numbers

No public page shows a Reliable Logistics number, so there is no rule.

## Why there is no adapter

ShipEzee's tracker answers a plain form, `POST https://shipezee.com/tracking` with `tracknbr`, without a session
or CAPTCHA, and names the barcode it cannot locate. No public number is known to see a found reply.

## Links

The tracker opens the number from its `tracknbr` parameter.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
