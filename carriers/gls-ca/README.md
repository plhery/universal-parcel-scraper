# GLS Canada

The adapter covers GLS Canada's domestic parcel tracker, formerly Dicom.

## Retrieval

The Canadian tracking widget sends an anonymous GET to `web.gls-canada.com/api/tracking/`.
The adapter reads the shipment whose complete tracking number matches the request. `NORECORD`
for that number means the carrier found no shipment.

A single parcel supplies its scan history in the carrier's order, with local terminal clocks.
For a shipment with several parcels, the adapter uses the shipment summary because the site
shows each parcel's history separately. The guest lookup gives the service, the scan locations,
the town the shipment goes to, and its weight and one parcel's sides in the units it states.
The separate postal-code lookup for proof of delivery is outside its scope.

## Numbers

The parcels seen carry `P` or `W` and eight digits, the last of them the remainder of the first
seven divided by seven. `gls-ca-1` suggests GLS Canada for that layout, at low confidence because
shops' own references take it too, and recognition asks the tracker with the same request. A
lookup from another country asks it once the other candidates have missed
(`servedCountriesOnly`). The library does not check the last digit.

## Testing

`GLS_CA_TRACKING_NUMBER=… GLS_CA_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/gls-ca`
