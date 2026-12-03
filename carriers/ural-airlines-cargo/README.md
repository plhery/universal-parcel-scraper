# Ural Airlines Cargo

Ural Airlines, based in Yekaterinburg, carries freight in the holds of its passenger flights. Its cargo site,
cargo.uralairlines.ru, tracks its air waybills. Select Ural Airlines Cargo explicitly and enter the air waybill with its
262 prefix, or the eight-digit serial.

## Numbers

Its air waybills are the prefix 262 and eight digits. No public page shows one, so there is no rule.

## Retrieval

The adapter reads `GET /api/cargo/262-<serial>`, the open JSON lookup the tracking page calls, without a session or
CAPTCHA. The reply's shipment names the waybill and lists its movements, each with a Cargo-IMP status code, an English
and a Russian wording, a station and its times. A shipment naming another waybill is indeterminate. An unknown waybill
gets HTTP 404 with a JSON reply naming the request, which the adapter reads as not found; a 404 that does not name it
is a schema failure, and an HTML page from the site's Qrator protection is a challenge.

Each movement's `time_utc` is its instant. `time_local`, the station's wall clock, serves only when the instant is
missing. Movements are listed newest first and staged from their Cargo-IMP code; the booked flights, the pieces and the
weights are not kept.

## Limitations

No public waybill is known, so the found reply's layout comes from the tracking page's script and the tests read a
synthetic reply. The status map holds the Cargo-IMP meanings of the codes; Ural Airlines' own wordings are unconfirmed.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

`URAL_AIRLINES_CARGO_TRACKING_NUMBER=… URAL_AIRLINES_CARGO_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/ural-airlines-cargo`
