# Atlas Air Cargo

Atlas Air Cargo shipments use enabled universal providers. There is no dedicated adapter.

Atlas Air, from Purchase, New York, flies freighters for airlines, forwarders and its own cargo customers. Its
tracker on jumpseat.atlasair.com also serves [Polar Air Cargo](../polar-air-cargo/README.md).

## Numbers

Its air waybills are the prefix 369 and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

The tracker's page reads a JSON service, `tracktraceapi/api/FreightContProvdr/GetFrieghtDtlByAwbNo?prfx=&serial=`,
without a session or CAPTCHA; an unknown waybill gets an empty route. With no public number to check its replies
against, there is no adapter.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
