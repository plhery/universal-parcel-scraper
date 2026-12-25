# Aeroméxico Cargo

Aeroméxico Cargo waybills are tracked through the JSON service behind its own tracking page.

Aeroméxico Cargo is the cargo division of Aeroméxico, Mexico's flag carrier, based in Mexico City. It sells cargo space on Aeroméxico flights. Track123 lists it as 墨西哥航空公司 (Aeroméxico); its cargo site is now amcargo.aeromexico.com.

## Numbers

Its air waybills are the prefix 139, which [IATA's accounting code list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf) gives Aeroméxico, and eight digits, the last the remainder by seven of the seven before it. Eleven digits are also GLS's and many other carriers', so detection offers Aeroméxico Cargo first but at low confidence, for eleven digits from 139 whose waybill check digit passes, and recognition asks the tracker, which confirms the waybill.

## How it works

The [tracking page](https://amcargo.aeromexico.com/track) asks `serv-amcargo.amsrvc.com/back-office/api/track/v3/139/<serial>`, without a login or CAPTCHA. The reply holds the airline's Cargo-IMP status answer (FSA) as text: before each milestone a line with the waybill, its airports, pieces and weight, then the milestone's code, flight, day and month, station and pieces. A lookup that fails to reach the service or hangs gets one more try.

- An unknown waybill gets HTTP 500 and "Track not found", which the page shows as a waybill that does not exist. "Track not information", its words for a waybill without milestones, is inconclusive.
- HTTP 429 is a rate limit.

## Notes

- A milestone has a code and no wording. The adapter uses the page's English words, and Cargo-IMP's for the codes the page leaves out.
- Dates have no year. The adapter takes the latest that puts the scan no later than a day after the lookup, so a waybill followed more than a year after its flight reads as this year's.
- Clocks are the station's, without an offset. Arrivals, manifests and papers received have the flight's day alone. Goods taken off a flight that lands after midnight keep the flight's day, and "-N" after the clock says it is the next day's.
- A booking's day is that of the booked flight, which can be ahead, so the booking keeps it in its words and has no date. A booking made once the goods are handed over keeps the stage before it.
- The page says "Available for delivery" once the destination has taken the goods off their last flight. The adapter waits until that covers all the pieces, and files a collection of part of them in transit.

## Links

The page has no address that opens a waybill, so no link rule reads one.

## Testing

`npm run test:carriers:live -- carriers/aeromexico-cargo` reads the public waybill in [numbers.json](numbers.json), or `AEROMEXICO_CARGO_TRACKING_NUMBER`, and asks an invented waybill with a valid check digit, or `AEROMEXICO_CARGO_UNKNOWN_NUMBER`.
