# AbujaErrands

AbujaErrands parcels use enabled universal providers. There is no dedicated adapter.

AbujaErrands.com of Wuse, Abuja, picks up and delivers official and business documents in Abuja
and across Nigeria. It is on NIPOST's list of registered courier companies.

## Numbers

Its tracking numbers have fourteen characters. No public page shows one, and the example in the
tracker's error message is not a sample, so there is no rule.

## Why there is no adapter

The home page's form asks `/api/v1/tracking/<number>` for JSON and shows the reply in place.
With no public number to check its replies against, there is no adapter.

## Links

The form reads the number only from its field, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
