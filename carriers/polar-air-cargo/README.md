# Polar Air Cargo

Polar Air Cargo shipments are tracked on Atlas Air's tracker, by air waybill.

Polar Air Cargo, part of Atlas Air Worldwide, flies freighters between the United States, Asia and Europe. Its
tracking page embeds Atlas Air's tracker. It has no adapter of its own: `tracking.adapter` is
[`atlas-air-cargo`](../atlas-air-cargo/README.md), whose folder explains the request, identity checks and
status handling.

## Numbers

Its air waybills are the prefix 403 and eight digits whose last is a check digit. The waybill the tracking page
opens by default is quarantined in `numbers.json`: the tracker answers it with an empty record. No public page
shows a waybill with history, so there is no rule.

## Links

The embedded tracker opens a waybill from `?pe=403&se={serial}`, which one number template cannot write.

## Testing

Set `POLAR_AIR_CARGO_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/atlas-air-cargo`.
