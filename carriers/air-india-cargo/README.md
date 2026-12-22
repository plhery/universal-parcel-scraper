# Air India Cargo

Air India Cargo is the cargo division of Air India, India's flag carrier in the Tata group, headquartered in Gurugram. It sells cargo space on Air India flights, Vistara's included since the two airlines merged. ParcelsApp lists it as Air India Cargo and Air Vistara Cargo, and Track123 as 印度快运航空 and 塔拉航空 (Vistara), with the sites airindia.in and airvistara.com.

## How it works

1. `direct`: its [iCargo portal](https://aicargoportal.airindia.com/icargoneoportal/app/main/) signs in as an
   anonymous guest through its GraphQL gateway, then asks for the waybill's summary and its activity with the
   portal's own named operations. The adapter sends the guest token as a bearer header.

## Notes

- The portal is the same iCargo product as China Airlines Cargo's, so the adapter uses its client and reading in
  [icargoNeo.ts](../china-airlines-cargo/icargoNeo.ts). See the
  [China Airlines Cargo README](../china-airlines-cargo/README.md) for how it merges rows, books later legs and
  completes a delivery. The activity codes are read as in SriLankan Cargo's
  [statuses.json](../srilankan-cargo/statuses.json).
- The gateway asks for the waybill as eleven digits without a hyphen. An unknown waybill comes back with no
  shipment and no activity, the only not-found.

## Limitations

- Goods can travel in parts. The stage is the newest activity's, so it can be ready for pickup while a part has not
  landed.
- The public sample ends with the notice to the consignee, so deliveries rest on the platform's other tenants.

## Numbers

Its air waybills are the prefix 098, which
[IATA's list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf)
gives Air India, and an eight-digit serial whose last digit is the first seven modulo 7. Enter the whole waybill or its
serial. Another carrier's eleven digits can begin with 098 too, so detection only suggests the airline, and recognition
asks the portal.

## Testing

Run `npm run test:carriers:live -- carriers/air-india-cargo`. It asks the public sample and an invented waybill. Set
`AIR_INDIA_CARGO_TRACKING_NUMBER` outside the repository for another.
