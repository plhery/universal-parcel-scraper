# CourierPlus

CourierPlus (CourierPlus Services Limited) is a Nigerian courier and logistics company. Its public tracker is
selfservice.courierplus-ng.com/track-shipment.

## How it works

1. `direct`: one `POST https://client-api.courierplus-ng.com/api/v1/public/track` with `{"tracking_no":["{number}"]}`
   as JSON:API, as the public tracking page sends it: with the access token its script gives every visitor and a fresh
   request key, without a session or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- A number the service does not hold leaves `data` empty with "No data found for the specified shipment numbers":
  only that is not found. An empty list with another message, a reply that is not a success, or any other HTTP status
  is inconclusive.
- The page draws each waybill's rows newest first: a status, a place and a date. A date with an offset is an instant;
  one without keeps its wall clock in `local_time`.
- The page calls a shipment delivered when any row's status contains "delivered", "Undelivered" included. The adapter
  stages rows by the shared wording rules instead.
- The delivery estimate is read as its day, as the page shows it without a zone.
- A shipment that names a waybill must name the number asked.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws, and its date format
  is not seen. The live check covers the route and its not-found answer.
- No weight or service. The destination state is the only part of the recipient's address the page shows, and the name
  under "Delivered to" is who took the parcel. The origin state and who created the shipment are not read.

## Numbers

Its waybills seen on its own tracker address are a digit, a letter and eleven digits. No rule claims them: the shape
is also La Poste's two-character layout, and nothing in the number names CourierPlus. Detection never offers the
carrier: shipments reach it by an explicit carrier, a tracking link or a universal provider's carrier name. The adapter
takes 5 to 40 letters, digits and hyphens.

## Links

The public tracker looks numbers up from its text box, so no address opens one shipment there. The older tracker on
trackplus.courierplus-ng.com took the number in its `query` parameter, and those addresses are read.

## Testing

Set `COURIER_PLUS_NG_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/courier-plus-ng`. The not-found check asks an invented number, or
`COURIER_PLUS_NG_UNKNOWN_NUMBER` when set.
