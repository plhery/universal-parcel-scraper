# S7 Cargo

S7 Cargo is the freight arm of S7 Airlines, Russia's largest private airline, based in Novosibirsk and Moscow. Its
site, cargo.s7.ru, tracks its air waybills. Select S7 Cargo explicitly and enter the air waybill with its 421 prefix,
or the eight-digit serial.

## Numbers

Its air waybills are the prefix 421 and eight digits. No public page shows one, so there is no rule.

## Retrieval

The adapter reads `GET /api/cargo-tracking/421-<serial>`, the open lookup the tracking page calls, without a session
or CAPTCHA. The reply names the waybill and lists its stages, each with a date, a Russian wording, a city and its
airport code. The page highlights the first stage as the latest one, and the adapter keeps that order. A reply naming
another waybill is indeterminate. An unknown waybill gets HTTP 204 with an empty body, the page's own "not found"
answer, which the adapter reads as not found. An HTML page in place of JSON is a challenge.

The page states that its dates are local times, so a date without an offset is the station's wall clock. The stages
carry no code: the shared wording classifier stages them. The weight, which the page writes in kilograms on each stage,
is kept when the stages agree on it: a stage can stand for a part of the waybill. The route and pieces are not kept.

## Limitations

No public waybill is known, so the found reply's layout comes from the tracking page's script and the tests read a
synthetic reply. The date format and the wordings S7 Cargo uses are unconfirmed.

## Links

The tracking page opens a waybill from its `number` parameter, written with the hyphen after the prefix.

## Testing

`S7_CARGO_TRACKING_NUMBER=… S7_CARGO_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/s7-cargo`
