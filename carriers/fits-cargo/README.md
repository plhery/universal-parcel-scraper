# Fits Cargo

Fits Cargo shipments use enabled universal providers. There is no dedicated adapter.

EightD, trading as Fits Cargo, is the cargo carrier of Sri Lanka's Fits Air, IATA code 8D. It flies freight on its
own aircraft and on partner airlines under its own air waybill. Its site, eightd.net, tracks those waybills.

## Numbers

Its air waybills are the prefix 319 and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

The tracking page posts the waybill as JSON to `track-shipments/details` with the page's session cookie and CSRF
token, without a login. Its answer for an unknown waybill is HTTP 404 with "Unable to fetch tracking details right
now.", the same words as for a failure. With no public number to tell the two apart, there is no adapter.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
