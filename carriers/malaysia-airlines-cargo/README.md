# MASkargo

MASkargo parcels use enabled universal providers. There is no dedicated adapter.

MASkargo is the cargo arm of Malaysia Airlines, based at Kuala Lumpur International Airport, carrying freight on Malaysia Airlines flights and its own freighters. ParcelsApp lists it as Malaysia Airlines MASKargo and Track123 as 马来西亚航空公司, with its site, www.maskargo.com.

## Numbers

Its air waybills are the prefix 232, which IATA's [SIS participant list](https://www.iata.org/globalassets/iata/services/financial-services/sis/wfsim/sis_participants_with_voting_rights_2026.pdf) gives Malaysia Airlines, and eight digits. No public page shows one, so there is no rule.

## Why there is no adapter

Its tracking page asks a JSON endpoint of its own with no CAPTCHA, but no public page shows one of its air waybills to build and test an adapter with. The endpoint, `/bin/mh/revamp/maskargo/shipment/tracking?awbShipmentTrackingNumber=<eleven digits>`, answers an unknown waybill with HTTP 500 and "Something went wrong". Its firewall refuses HTTP/2 clients, so the catalog links and checks the same page on www.malaysiaairlines.com, which answers them.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
