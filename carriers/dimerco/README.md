# Dimerco

Dimerco parcels use enabled universal providers. There is no dedicated adapter.

Dimerco Express Group is a Taipei forwarder of air and ocean freight focused on Asia-Pacific. 17TRACK, AfterShip and Ship24 list it as Dimerco Express Group, with its site, dimerco.com.

## Numbers

Its ocean house bills are DFS and nine digits, as the demo data in its tracker's script shows, but no public page shows the layout of its air numbers, so there is no rule.

## Why there is no adapter

Its tracker page, `https://myhome.dimerco.com/TrackAndTrace/#/?KeyValue=<number>`, asks
`https://hqesmapi.dimerco.com/TrackAndTraceAPI/V3NewAPIV2/CSP_ExternalWeb/getTrackandTraceShipmentData?KeyValue=<number>`
with the number itself, with no key or cookie. A negative `ReturnMSG.errorCode` is a number it does not hold
("Tracking Number Doesn’t Exist"). A found reply fills one of `AMSTrackingData`, `OMSTrackingData`, `DASTrackingData`,
`TMSTrackingData` or `RMSTrackingData`, each with a `ShipmentHeader` (mode, house number, origin, destination,
quantity, weight), `RoutingInfoData` and `MilestonesData` rows of milestone, location and date. The page shows those
values as the API gives them, so their date format and milestone wording are not in its code, and the only public
number, the ocean house bill in its script's demo data, has expired.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
