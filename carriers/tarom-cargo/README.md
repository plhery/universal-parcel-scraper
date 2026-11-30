# TAROM Cargo

TAROM Cargo shipments use enabled universal providers. There is no dedicated adapter.

TAROM, Romania's national airline, carries freight in the holds of its passenger flights. Its Track&Trace page
sends air waybills to CHAMP's freight.aero tracker.

## Numbers

Its air waybills are the prefix 281 and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

CHAMP's freight.aero tracker, which lists RO 281 for TAROM, answers an air waybill only after a reCAPTCHA. Biman's
adapter reads that tracker through the browser service ([`freightAero.ts`](../biman-bangladesh/freightAero.ts)); with
no public number of this airline to check its replies against, there is no adapter.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
