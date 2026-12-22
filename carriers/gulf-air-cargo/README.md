# Gulf Air Cargo

Gulf Air Cargo is the cargo service of Gulf Air, Bahrain's national airline, which sells it as Falcon Cargo and carries
freight on its flights through Bahrain. CHAMP Cargosystems tracks its air waybills.

## Numbers

Its air waybills are the prefix 072, which IATA's
[SIS participant list](https://www.iata.org/globalassets/iata/services/financial-services/sis/wfsim/sis_participants_with_voting_rights_2026.pdf)
gives Gulf Air, and eight digits, the last the first seven's remainder by seven. Enter the whole waybill or its serial.
Another carrier's eleven digits can begin with 072 too, so detection only suggests the airline, and recognition asks the
page.

## How it works

1. `direct`: `GET https://ebooking.champ.aero/trace/trace.asp?Carrier=GF&Shipment_text=<waybill>&Header=no&Site=GulfAir`,
   CHAMP's shipment history page. It needs no session or key, and asks a reCAPTCHA only without the airline's site name.
2. `retry`: the same request once more when the first did not reach the page.

"Could not find AWB" for the whole waybill is the only not-found. A waybill that has only bookings is listed without a
history.

## Notes

- Each part of the shipment has its table, newest first: a sentence with its status in bold, and a day without a year.
  [statuses.json](statuses.json) files the bold words. A day takes the latest year that puts it at most a week ahead,
  as goods are manifested for the next days' flights.
- Bookings are left out: they carry their flight's day, not their own, and every change of plan adds more.
- A flight's arrival is printed with the flight's day. One that stands before an older scan happened after midnight and
  takes the next day.
- Departures and manifests have no clock, so the page's order counts within a day.
- Goods "received from shipper" after a flight are changing planes, so they are in transit, not accepted again.
- A waybill delivered in parts is delivered once its delivered pieces reach its total, as on
  [Biman's tracker](../biman-bangladesh/README.md).

## Limitations

- Public samples end before a delivery, so arrivals, notices and deliveries rest on CHAMP's words and synthetic pages.
- Origin, destination and pieces are kept in the sentences only.
- The page answers EgyptAir (MS), Croatia Airlines (OU), Royal Air Maroc (AT) and Air Mauritius (MK) the same way. They
  wait for a public waybill.

## Testing

Run `npm run test:carriers:live -- carriers/gulf-air-cargo`. It asks the public sample and an invented waybill. Set
`GULF_AIR_CARGO_TRACKING_NUMBER` outside the repository for another.
