# MAKESEND

MAKESEND is the brand of Makesend Express Co., Ltd. in Bangkok. It delivers parcels the same day
in Bangkok and nearby provinces with its own riders and vehicles, including chilled parcels and
cash on delivery. Its site is makesend.asia.

## How it works

1. `direct`: the two requests the tracking page's script makes. `POST https://app.makesend.asia/api/generateAPIHeader`
   with an empty form gives any visitor a client token, a timestamp and a signature. Then
   `POST https://api-merchant.makesend.asia/api/msa/tracking` with `{"trackingID": "<number>"}` sends them as the
   `Client-Token`, `Time-Stamp` and `Time-Signature` headers. No cookie, account or CAPTCHA. The three values are
   fetched for each lookup and never kept.
2. `retry`: one more attempt when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The web server answers 403 to a post without a length, so the empty form goes out with one.
- `{"resCode": 404, "message": "Tracking ID not found"}` is not found. Any other result code is inconclusive, and so is
  a signature the service refuses (HTTP 402).
- The page heads a parcel with the number its reply names: an answer for another number is inconclusive.
- Steps come newest first, each with an English status, a time and a note. The page draws Delivered, Delivered
  (Delay) and Re-Delivered as a delivery and Delivering with a deadline: the adapter reads them as delivered and out
  for delivery, and stages other statuses by the shared wording rules. The note follows the status in the
  description, except on Delivering, where the page shows its deadline instead.
- Times without an offset keep their wall clock in `local_time`; one with an offset is an instant.
- The service gives no deadline: the page's script works out "before 18:00" or "before 20:00" from the pickup and
  drop provinces and the pickup round. The adapter keeps the same table, on the day the parcel went out.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws, and the format of a
  step's time is not known. The live check covers the signing, the route and its not-found answer.
- No place or weight, and no delivery estimate before the parcel is out for delivery.

## Numbers

The site's form example shows MS and digits, and the tracker takes up to 32 characters. No public page shows a real
number, so there is no rule and detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name. The adapter takes 5 to 32 letters, digits and hyphens with a digit, in capitals as
the page sends them.

## Links

`app.makesend.asia/tracking?t=<number>` opens one parcel: the server writes the number into the form and the page's
script looks it up.

## Testing

Set `MAKESEND_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/makesend`. The not-found check asks an invented number, or
`MAKESEND_UNKNOWN_NUMBER` when set.
