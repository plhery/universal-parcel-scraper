# Tapuz Delivery

Tapuz Delivery (תפוז שליחויות) is an Israeli courier delivering online shops' parcels across Israel with its own
couriers, same day or next day. Shops book it through its API and its Shopify and Wix apps. Its site is
tapuzdelivery.co.il; its tracker runs on Baldar, a courier-management system many Israeli couriers share, and the
adapter asks Tapuz's own Baldar host.

## How it works

1. `direct`: one `POST https://crm.tapuzdelivery.co.il/Baldar/DeliveryStatus.aspx/GetStatus` with
   `{"deliveryNumber":"{number}","customerCode":-1}`, as the tracking page sends it, with no cookie, login or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The page method answers `{"d": text}`. An empty text is the page's "לא נמצאו פרטים" (no details found): only that is
  not found. `ERROR`, or no text, is inconclusive.
- Any other text lists the deliveries that match the input, then `^~^` and a JSON history. Each delivery gives its
  number, a date and time, its status and the receiver's name. The adapter reads the delivery's status, its receiver's
  name and the history rows: a date, a time and a comment.
- The lookup also matches the input against the orderer's name and phone, so it can list unrelated deliveries. The
  adapter reads only the delivery whose number is the input; a reply without it is inconclusive. Beside other
  deliveries, the history may be theirs, so the adapter then reads the status alone.
- Rows give no zone: each keeps its wall clock in `local_time`. Statuses and comments are in Hebrew, which the shared
  wording rules do not read, so a parcel has no stage unless its wording is English.
- The text messages the reply carries are not read: the page doesn't show them, and no real one has been seen.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script reads, and its date format
  is not seen. The live check covers the route and its not-found answer.
- No stage for Hebrew wording, no place and no delivery estimate. The comments are the courier's own text.

## Numbers

Its tracker looks up delivery numbers from Baldar. No public page shows one, so there is no rule and detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5
to 12 digits.

## Links

Its tracker reads the number from a text box only, so no link names it. The catalog checks the tracker's host,
since the main site turns away repeated requests.

## Testing

Set `TAPUZ_DELIVERY_TRACKING_NUMBER` outside the repository for a found delivery and run
`npm run test:carriers:live -- carriers/tapuz-delivery`. The not-found check asks an invented number, or
`TAPUZ_DELIVERY_UNKNOWN_NUMBER` when set.
