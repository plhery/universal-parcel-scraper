# Avianca Cargo

Avianca Cargo waybills are tracked through the lookup of its own e-Tracking page.

Avianca Cargo, formerly Tampa Cargo, is the Avianca group's cargo airline, based in Colombia and flying freight across the Americas.

## Numbers

Its air waybills are an airline's prefix and eight digits, the last the remainder by seven of the seven before it. The prefix is 729, Tampa Cargo's, on its own waybills; the adapter also takes the group's other airlines': 134 (Avianca), 202 (TACA) and 133 (LACSA). Eleven digits are also GLS's and many other carriers', so detection offers Avianca Cargo first but at low confidence, for eleven digits from 729 whose waybill check digit passes, and recognition asks the lookup, which confirms the waybill.

## How it works

The [e-Tracking page](https://cargoapps.aviancacargo.com/#/e-tracking) asks `/ppq/GetTrackingAwb?guideNumber=<prefix>-<serial>` for a waybill, without a login or CAPTCHA. The reply is JSON: the waybill's airports, pieces, weight and booked flights, and its milestones, the newest of each kind in `shipment_history` and all of them in `shipment_history_complete`. The adapter reads the full list. A lookup that fails to reach the tracker or hangs gets one more try.

- An unknown waybill gets HTTP 500 and "La consulta genero un error", the words for a failed query, so that answer is inconclusive, not not found. So does a waybill whose record the airline no longer keeps.
- HTTP 429 is a rate limit.
- Akamai refuses a client whose user agent does not begin like a browser's, `Mozilla/5.0 (`. The library's own passes; a host that sets another needs that form.

## Notes

- A milestone has a wording and no code. The Cargo-IMP code is the one the page's script gives the wording.
- Each time carries its station's offset.
- A milestone with a negative count of pieces takes an earlier scan back, so both are left out.
- A booking or a manifest is written again each time an office saves it. The last of a run stands. A booking made once the goods are handed over is shown at the stage of the scan before it: a new flight does not say that they left.
- The country of destination is read from the waybill's airport when that airport's clock belongs to one country, as Bogotá's does and Miami's does not.
- The pieces of a shipment can be collected apart. It is delivered once those collected at the destination reach the stated number.

## Links

The page opens a waybill at `/#/e-tracking/details/<prefix>-<serial>`. A pasted link is read there.

## Testing

The public sample is too old for the tracker to keep. Set `AVIANCA_CARGO_TRACKING_NUMBER` outside the repository for a found waybill and run `npm run test:carriers:live -- carriers/avianca-cargo`. The other check asks an invented waybill with a valid check digit, or `AVIANCA_CARGO_UNKNOWN_NUMBER` when set.
