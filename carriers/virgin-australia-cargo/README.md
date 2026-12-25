# Virgin Australia Cargo

Virgin Australia Cargo carries air cargo on Virgin Australia's network from its Brisbane base. Track123 lists it as 维珍澳大利亚航空, with its site, www.virginaustralia.com.

## How it works

1. `direct`: its [iCargo portal](https://va-icargo-nextgen.ibsplc.aero/icargoneoportal/app/main/#/app/tracking/awb) signs in as an
   anonymous guest through its GraphQL gateway, then asks for the waybill's summary and its activity with the
   portal's own named operations. The adapter sends the guest token as a bearer header.

## Notes

- The portal is the same iCargo product as China Airlines Cargo's, so the adapter uses its client and reading in
  [icargoNeo.ts](../china-airlines-cargo/icargoNeo.ts), with the activity codes of
  [SriLankan Cargo](../srilankan-cargo/README.md). See the [China Airlines Cargo README](../china-airlines-cargo/README.md)
  for how it merges rows, books later legs and completes a delivery.
- The office in Sydney books and rebooks the goods of every station. Those bookings keep Sydney's clock and have no
  place, or a parcel out of Brisbane would look as if it went back to Sydney.
- The cargo page on www.virginaustralia.com still links the older portal at va-icargo.ibsplc.aero, which only sends
  its visitors to this one.

## Limitations

- Select Virgin Australia Cargo and enter the full air waybill. Every airline uses the same waybill format, so
  detection does not offer it.
- Flight numbers stay in the event wording. The guest queries ask for the movements and their pieces alone, so a
  reply holds no weight; pieces and routing are not returned as fields.

## Numbers

Its air waybills are the prefix 795 and an eight-digit serial whose last digit is the first seven modulo 7. No public page shows one, so the corpus holds no sample.

## Testing

```sh
VIRGIN_AUSTRALIA_CARGO_TRACKING_NUMBER=… VIRGIN_AUSTRALIA_CARGO_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/virgin-australia-cargo
```
