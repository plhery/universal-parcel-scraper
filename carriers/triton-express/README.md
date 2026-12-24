# Triton Express

Tracks road waybills of Triton Express, a South African courier and road freight company. Its Quick Track page on
www.tritonexpress.co.za frames a public form on login.tritonexpress.co.za, which submits to `triton/trackit` on the
same host.

## How it works

1. `direct`: one GET of `trackit` with the waybill as `waybillNo` and the form's hidden public user and level
   (`pUser=PUBLIC`, `pLevel=P`), which answers an HTML page: a waybill summary with the number asked and the service,
   a proof of delivery table, then the detailed scans, oldest first, each an event, a branch's town, a day and a
   time to the minute. A number the tracker does not hold gets the form again with "No information could be found
   for your selection criteria", the only not-found.
2. `retry`: the same request once more after it fails to reach the site or hangs.

The tracker needs no session, cookie or CAPTCHA. Recognition asks the same lookup.

## Notes

- Without the public user and level the tracker fails with HTTP 500.
- The host sends its certificate without DigiCert's intermediate, so the adapter trusts that intermediate for its
  own requests.
- The tracker reads the number case by case, as the form's upper-casing hides: the adapter asks in upper case.
- Scans are read on South Africa's clock, which keeps UTC+2 all year.
- The scans after a delivery that say its proof of delivery was filed keep the delivery's stage. Other events are
  staged by the carrier's map, else by the shared wording rules.
- The proof of delivery gives who signed and when, once the waybill is delivered. More than one of them are parts of
  a waybill, and none is read.
- The summary's From and To are never read: the page cuts them after fifteen characters, a street or a suburb alike.

## Limitations

- The form also takes a collection request or a customer reference; the adapter asks for the waybill only.

## Numbers

The public sample is three letters and eight digits, a shape other carriers share, so no rule names Triton Express:
waybills reach it by an explicit carrier or a universal provider's carrier name.

## Links

`trackit` with `waybillNo`, `pUser=PUBLIC` and `pLevel=P` opens the waybill's page directly.

## Testing

Set `TRITON_EXPRESS_TRACKING_NUMBER` (and `TRITON_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/triton-express`.
