# Air Algérie Cargo

Air Algérie Cargo shipments use enabled universal providers. There is no dedicated adapter.

Air Algérie, Algeria's national airline, carries freight on its passenger flights and its own freighters.

## Numbers

Its air waybills are the prefix 124 and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

CHAMP's freight.aero tracker, which lists AH 124 for Air Algérie, answers an air waybill only after a reCAPTCHA. Biman's
adapter reads that tracker through the browser service ([`freightAero.ts`](../biman-bangladesh/freightAero.ts)); with
no public number of this airline to check its replies against, there is no adapter.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
