# Ural Airlines Cargo

Ural Airlines Cargo shipments use enabled universal providers. There is no dedicated adapter.

Ural Airlines, based in Yekaterinburg, carries freight in the holds of its passenger flights. Its cargo site,
cargo.uralairlines.ru, tracks its air waybills.

## Numbers

Its air waybills are the prefix 262 and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

The tracking page reads `GET /api/cargo/262-<serial>`, an open JSON lookup without a session or CAPTCHA. An unknown
waybill gets HTTP 404, which the page shows as a failed request. With no public number to check its replies
against, there is no adapter.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
