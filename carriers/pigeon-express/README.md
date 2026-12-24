# Pigeon Express

Pigeon Express parcels are tracked on its own tracker.

## Numbers

Pigeon Express is a Bulgarian courier. A shipment's reference number has twelve digits, and
each package label adds a dash and the package index. Its API documentation gives both forms;
only its shipment detail endpoint takes the package barcode. A redirected or returned shipment
continues under a new reference number.

Twelve digits are shared with FedEx and many other carriers, and the package barcode reads as
thirteen digits once the dash is stripped, so no rule claims either form.

## How it works

The tracking page posts `{"tracking_code": …}` to `track.pigeonexpress.com/track` with the CSRF token of its
meta tag, which is empty, and the route takes it without a session or CAPTCHA. The adapter posts the same and
reads the result for the number: the shipment's reference, its expected delivery date and its history, each event
with its status code, name, date and place. A lookup that fails to reach the tracker or hangs gets one more try.

- `found: false` with "Пратката не е намерена", "shipment not found", is a number the tracker does not hold:
  not found.
- A shipment without history has no history yet.
- A refusal, a `found: false` with another message, or a shipment under another reference is inconclusive.
  HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- Events are staged by their status codes: those the API documentation words, recorded in `statuses.json`,
  and those the tracking page's icon and progress maps list. A complaint and a redirection request move nothing,
  so a delivery stands under them. Names are in Bulgarian, which the shared wording rules do not read, so an
  event with another code has no stage.
- An event named only "DELIVERY" with a linked shipment takes the page's name for its code; the linked shipment's
  number is left out, and the adapter does not follow it.
- The expected delivery date is dropped once the shipment is collected or stopped, as the page drops it.
- An event's date has no zone and the page shows it unchanged, so it is kept as a wall clock.
- The pickup point is the office the parcel waits at or was collected from; the office that accepted it is not.
- The page writes the total weight in kilograms. The amount to pay on delivery has no field in a result.
- No public number is known to be live, so the found reply is synthetic, in the layout the tracking page's
  script reads.

## Links

The public tracker opens one shipment from its `tracking_number` parameter, as the API
documentation describes.

## Testing

Set `PIGEON_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/pigeon-express`. The not-found check asks an invented number, or
`PIGEON_EXPRESS_UNKNOWN_NUMBER` when set.
