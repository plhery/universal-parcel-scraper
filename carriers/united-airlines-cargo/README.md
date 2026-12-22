# United Cargo

United Cargo waybills are tracked on its own tracking page.

United Cargo is the cargo division of United Airlines, based in Chicago, carrying freight in the holds of United's passenger fleet. ParcelsApp lists it as United Airlines Cargo and Track123 as 美国联合航空.

## Numbers

Its air waybills are the prefix 016, which IATA's [SIS participant list](https://www.iata.org/globalassets/iata/services/financial-services/sis/wfsim/sis_participants_with_voting_rights_2026.pdf) gives United Airlines, and eight digits, the last the remainder by seven of the seven before it. Eleven digits are also GLS's and many other carriers', so detection offers United Cargo first but at low confidence, for eleven digits from 016 whose last can be the check digit, and recognition asks its page, which confirms the waybill.

## How it works

The [tracking page](https://www.unitedcargo.com/en/us/track) opens a waybill at `/en/us/track/awb/016-<serial>`, without a login or CAPTCHA. The hyphen is required. The server writes the waybill's record into the page's `__NEXT_DATA__`: its airports, pieces, weight and service, the milestones, the flights and the messages of US customs. The adapter reads that record. A lookup that fails to reach the page or hangs gets one more try.

Akamai resets the connection of a client whose user agent does not begin like a browser's, `Mozilla/5.0 (`, or that names Chrome without its client hints. The library's own user agent passes; a host that sets another needs that form.

## Notes

- Each milestone has its time on the station's clock and in UTC. The adapter keeps the station's clock with the offset between the two.
- A booking is made at an office that can be far from the goods, and a customs message names the port of entry while the goods are in the air or have gone on. Both have a place only where the goods are.
- The papers have milestones of their own, "Documents Received" and "Documents Delivered", which can come after the goods' delivery. They keep the stage before them, as do customs messages about the bond and the food agency's notice.
- The pieces of a shipment can be collected apart. It is delivered once those collected at the destination reach the stated number.
- The house waybills under a master waybill, and what they contain, are not read.
- The catalog checks United's newsroom, united.mediaroom.com, as the cargo site resets its probe.

## Testing

`npm run test:carriers:live -- carriers/united-airlines-cargo` asks the public sample and an invented waybill with a valid check digit. `UNITED_AIRLINES_CARGO_TRACKING_NUMBER` and `UNITED_AIRLINES_CARGO_UNKNOWN_NUMBER` replace them.
