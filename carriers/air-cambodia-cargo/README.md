# Air Cambodia Cargo

Air Cambodia Cargo parcels use enabled universal providers. There is no dedicated adapter.

Air Cambodia Cargo is the freight service of Air Cambodia, Cambodia's flag carrier, which was called Cambodia Angkor Air until it renamed itself. The airline is based in Phnom Penh and carries cargo in the holds of its passenger flights. Track123 lists it as 柬埔寨吴哥航空 (Cambodia Angkor Air), without a site.

## Numbers

Its air waybills are the prefix 188, which [IATA's accounting code list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf) gives Air Cambodia, and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

Its tracker reads `GET https://apicargo.aircambodia.com/api/v1/CARGO/Booking/GetBookingByAWB?awbNo=<waybill>` with an `api-key` header that its public page ships, the same for every visitor. An unknown waybill gets HTTP 200 and an empty body, and the service can take over 25 seconds. No public waybill it knows has been found, so no shipment reply has been seen.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
