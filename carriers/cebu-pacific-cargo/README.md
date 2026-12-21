# Cebu Pacific Cargo

Cebu Pacific Cargo, sold as CEB Cargo, is the cargo service of Cebu Pacific (Cebu Air, Inc.), the Philippine low-cost airline based in Pasay, Metro Manila. It carries freight on the airline's domestic and international flights and its ATR freighters. ParcelsApp lists it as Cebu Pacific Cargo, with the site www.cebupacificair.com, and Track123 as 菲律宾宿务航空公司, with the site cebupacificaircargo.com.

## How it works

1. `direct`: `GET https://cebu.smartkargo.com/FrmAWBTracking.aspx?AWBPrefix=203&AWBNo={serial}`. The tracker answers the link on the page itself.
   It uses the shared SmartKargo helper in [`akasa-air-cargo`](../akasa-air-cargo/smartKargo.ts).

- The result must name the whole waybill asked. An unknown waybill is the tracker's "No Records Found"
  beside its own echo of the prefix and serial; anything else without a waybill is a changed page.

## Notes

- Booking and acceptance rows have their own event clock. The flight milestones only give the flight
  clock, which for a departure or an arrival is the time of that movement. No clock has an offset, so
  all stay station wall clocks.
- This tenant writes its dates month first, unlike the platform's other tenants on the shared helper: its
  public sample is booked, flown and delivered on three consecutive days that way, and a month apart the
  other way round.
- The milestones are the platform's English words, staged as [Akasa's](../akasa-air-cargo/statuses.json);
  a manifest row keeps no stage, as the departure follows it.
- Pieces, route, flights and containers are not kept.

## Limitations

- Select Cebu Pacific Cargo and enter the full air waybill. Every airline uses the same waybill format, so
  detection does not offer it.

## Numbers

Its air waybills are the prefix 203, which [IATA's accounting code list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf) gives Cebu Pacific Air, and an eight-digit serial whose last digit is the first seven modulo 7. Other airlines' waybills differ only by their prefix, so there is no rule.

## Testing

Set `CEBU_PACIFIC_CARGO_TRACKING_NUMBER` (and `CEBU_PACIFIC_CARGO_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/cebu-pacific-cargo`.
