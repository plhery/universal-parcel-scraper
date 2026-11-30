# Polar Air Cargo

Polar Air Cargo shipments use enabled universal providers. There is no dedicated adapter.

Polar Air Cargo, part of Atlas Air Worldwide, flies freighters between the United States, Asia and Europe. Its
tracking page embeds [Atlas Air's](../atlas-air-cargo/README.md) tracker.

## Numbers

Its air waybills are the prefix 403 and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

The page embeds Atlas Air's tracker, which reads a JSON service, `tracktraceapi/api/FreightContProvdr/GetFrieghtDtlByAwbNo?prfx=&serial=`,
without a session or CAPTCHA; an unknown waybill gets an empty route. With no public number to check its replies
against, there is no adapter.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
