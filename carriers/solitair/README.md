# SolitAir

SolitAir shipments use enabled universal providers. There is no dedicated adapter.

SolitAir Express Air Cargo is a Dubai cargo airline. Its flight tracker, on flighttracker.solitairholding.com, runs
on Awery's cargo platform and tracks the air waybills it carries.

## Numbers

The tracker takes an air waybill as its three-digit prefix, a hyphen and eight digits. No public page shows one
SolitAir carried, so there is no rule.

## Why there is no adapter

The tracker reads `GET /api/tracking/<waybill>`, an open JSON lookup without a session or CAPTCHA. An unknown waybill
gets an empty `tracking` list. No public number is known to see a found reply.

## Links

The tracker opens a waybill from its `/v2/<waybill>` address.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
