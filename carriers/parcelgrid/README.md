# ParcelGrid

ParcelGrid is the courier of Escrow Courier Networks Limited. It takes parcels at drop-off branches
in Nairobi's CBD to pickup points upcountry, next day, with payment on delivery. It is on
the Communications Authority of Kenya's register of licensed postal and courier operators.

## How it works

1. `direct`: `GET https://escrowcourier.com/api/track?tracking=<number>`, the lookup the tracking page's script
   makes, with the `#` encoded. It needs no session or token.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is JSON: the parcel in `data` with its number, its status as a code and a label, the times of its
  main steps, its journey and its pickup station. Journey steps carry a status code, a label, a title, a free
  description, an instant with its offset and a branch. The number must be the one asked.
- A number the tracker holds nothing for gets HTTP 404 with the error code `NOT_FOUND`. Only that answer is not
  found. HTTP 400 with `INVALID_TRACKING` is a number of another shape. Another 404, a redirect or another error
  status is a tracker out of service; HTTP 403 or a verification page is a challenge, and a reply that is not the
  expected JSON, such as the site's page for an unknown path, is a schema failure.

## Numbers

The tracker accepts two to six letters, `#` and four to eight digits, and refuses a number without its `#`; the
library adds it back. No public number can be kept as a sample, so there is no rule.

## Notes

- Steps are staged by their status code and keep its label. Titles and descriptions are left out: titles restate
  the code, and descriptions name the staff who scanned the parcel. Branches the tracker leaves as `unknown` are
  dropped.
- The parcel's own status sets its stage; the newest staged step stands in for a code the map does not know.
- A parcel without a journey gets the times of its main steps under the labels of the steps they mirror.
- The customer is the recipient. The pickup station, with its address and town, is the pickup point; the
  destination repeats it, and the station's phone is dropped.
- The tracking page's example number is a real parcel that names its customer, so it is a live-test input
  outside the repository rather than a sample. The parcel reply is checked against a synthetic reply.

## Links

`escrowcourier.com/track?tracking=<number>` opens one parcel, with the `#` encoded as `%23`.
The www host answers 404.

## Testing

Set `PARCELGRID_TRACKING_NUMBER` outside the repository and run `npm run test:carriers:live -- carriers/parcelgrid`.
The not-found check asks for an invented number unless `PARCELGRID_UNKNOWN_NUMBER` names another.
