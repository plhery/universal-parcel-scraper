# S7 Cargo

S7 Cargo shipments use enabled universal providers. There is no dedicated adapter.

S7 Cargo is the freight arm of S7 Airlines, Russia's largest private airline, based in Novosibirsk and Moscow. Its
site, cargo.s7.ru, tracks its air waybills.

## Numbers

Its air waybills are the prefix 421 and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

The tracking page reads `GET /api/cargo-tracking/421-<serial>`, an open lookup without a session or CAPTCHA. An
unknown waybill gets HTTP 204 with an empty body. No public number is known to see a found reply.

## Links

The tracking page opens a waybill from its `number` parameter, written with the hyphen after the prefix.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
