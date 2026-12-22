# American Airlines Cargo

American Airlines Cargo parcels use enabled universal providers. There is no dedicated adapter.

American Airlines Cargo is the cargo division of American Airlines, based in Fort Worth, Texas, carrying air freight on the airline's passenger and cargo network. ParcelsApp lists it as American Airlines Cargo, with its site, www.aacargo.com, and Track123 as 美国航空公司 (American Airlines), with its tracking page.

## Numbers

Its air waybills carry American Airlines' IATA prefix and an eight-digit serial, as every air waybill does, so there is no rule beyond the prefix.

## Why there is no adapter

Its tracking page asks `https://www.aacargo.com/api/tracking/awbs/<eleven digits>`, a JSON service without a login or CAPTCHA. Akamai refuses curl with 403 and lets through a client whose user agent begins like a browser's, `Mozilla/5.0 (`, as this library's does. An unknown waybill gets `error: true` and an empty `airWayBillTrackingHistoryDtos` list. The waybills public pages show are unknown to it, so no milestone has been seen.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
