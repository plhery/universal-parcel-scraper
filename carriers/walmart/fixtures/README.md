# Fixtures

Synthetic replies of `GET https://www.walmart.com/api/tracking?trackingId={number}&language=en`, in the
form the service gives them, with made-up numbers, people, places and times: `delivered.json` is a
parcel flown to another state, `in-transit.json` one on its way that needs a signature, and
`returned.json` one the service answers with a headline alone. `unknown.json` is the body of the
HTTP 520 it gives a number it does not hold.
