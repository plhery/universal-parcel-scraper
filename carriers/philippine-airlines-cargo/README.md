# PAL Cargo

PAL Cargo is the freight business of Philippine Airlines, based at Manila's Ninoy Aquino International Airport, carrying cargo on its flights. ParcelsApp lists it as Philippine Airlines Cargo and Track123 as 菲律宾航空公司.

## Numbers

Its air waybills are the prefix 079, which IATA's [SIS participant list](https://www.iata.org/globalassets/iata/services/financial-services/sis/wfsim/sis_participants_with_voting_rights_2026.pdf) gives Philippine Airlines, and eight digits, the last the remainder by seven of the seven before it. The adapter also takes the eight digits alone. Eleven digits are also GLS's and many other carriers', so detection offers PAL Cargo first but at low confidence, for eleven digits from 079 whose last can be the check digit, and recognition asks the tracker, which confirms the waybill.

## How it works

The [tracker](https://cargo.pal.com.ph/Tracking/AWB) runs on CargoFlash's iCMS, as [Garuda Indonesia Cargo](../garuda-indonesia-cargo/README.md)'s does, and the adapter shares that one's code: the guest lookup of the page's frame, a latest event and the airport movements, on station clocks without offsets. An unknown waybill gets empty tables, for which the frame says "No Record Found".

The server sends its certificate without the intermediate, Corporation Service Company RSA DV SSL CA 2, which Node does not fetch itself. The adapter trusts that one, which [certificate.ts](certificate.ts) holds, over the global fetch and through a host's own fetcher.

## Limitations

- The reply also names the forwarder and the staff who keyed the booking. They, the flight schedule, pieces and weights are left out.
- The intermediate certificate expires in May 2035. A certificate PAL takes from another authority needs its own intermediate.

## Testing

`npm run test:carriers:live -- carriers/philippine-airlines-cargo` reads the public waybill in [numbers.json](numbers.json), or `PHILIPPINE_AIRLINES_CARGO_TRACKING_NUMBER`, and asks an invented waybill with a valid check digit, or `PHILIPPINE_AIRLINES_CARGO_UNKNOWN_NUMBER`.
