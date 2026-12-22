# Qantas Freight

Qantas Freight waybills are tracked on its own online tracking.

Qantas Freight is the cargo division of Qantas, based in Sydney, carrying freight in Qantas and Jetstar aircraft and on its own freighters. ParcelsApp lists it as Qantas Airways Cargo and Track123 as 快达航空公司.

## Numbers

Its air waybills are the prefix 081, which IATA's [SIS participant list](https://www.iata.org/globalassets/iata/services/financial-services/sis/wfsim/sis_participants_with_voting_rights_2026.pdf) gives Qantas, and eight digits, the last the remainder by seven of the seven before it.
Detection suggests Qantas Freight first, at low confidence, for eleven digits from 081 whose waybill check digit
passes, and recognition asks its tracker: other carriers' eleven digits can look the same.

## How it works

The [tracking page](https://freight.qantas.com/en-au/online-tracking) posts a list of waybills, `["081-<serial>"]`, to `/freight-tracking/tracking/public/trackshipments`, without a login or CAPTCHA. The hyphen is required. The reply has the waybill's airports, pieces, weight, product, consignee and shipper, and its milestones, each with a Cargo-IMP code, a wording, the station, the flight and a time with the station's offset. The adapter posts a list of one. A lookup that fails to reach the tracker or hangs gets one more try.

The site leaves some clients waiting without an answer, `curl` and an automated Chromium among them, while Node's `fetch` with a browser's user agent is answered. The adapter therefore sends a browser's user agent instead of the library's.

## Notes

- Qantas's [tracking glossary](https://freight.qantas.com/en-au/help/tracking-glossary) explains each milestone. Its wording sets the stage, as one code can have two: RCF is "Prepared for onward flight" at a transfer port and "Prepared for collection" at the destination.
- A booking repeats for each flight it names. The adapter gives one scan with all its flights.
- A booking can be made by an office far from the goods, so it has a place only where the goods are.
- The pieces of a shipment can be collected apart. It is delivered once those collected at the destination reach the stated number.
- The catalog checks Qantas's page about Qantas Freight on www.qantas.com, as the freight site does not answer a plain request.

## Testing

`npm run test:carriers:live -- carriers/qantas-cargo` asks the public sample and an invented waybill with a valid check digit. `QANTAS_CARGO_TRACKING_NUMBER` and `QANTAS_CARGO_UNKNOWN_NUMBER` replace them.
