# Mr. Courier

Mr. Courier parcels are tracked on its own tracker.

Mr. Courier, Mr. Courier Shpk of Tirana, is an Albanian courier, transport and warehousing
company that delivers documents and parcels within Albania.

## Numbers

A comment in the tracking page's script gives one code, `MR` and six digits, as an example. One
example does not prove the layout, and six digits are too few to tell it from other carriers'
numbers, so there is no rule. The example and its source are in [`numbers.json`](numbers.json).

## How it works

The tracking page posts the code to its back office's web service,
`backoffice.mrcourier.al/webservice.php?operation=GetTracking`, as JSON in the form field `element`,
without a session or CAPTCHA. The adapter posts the same and reads the history: each row's date and
message. A lookup that fails to reach the tracker or hangs gets one more try.

- "Dergesa nuk u gjet" ("the shipment was not found") is a code the service does not hold: not found.
- A history without rows has no history yet.
- Another error, such as "Invalid Method", is inconclusive. HTTP 429 is a rate limit, and another HTTP
  answer an unavailable tracker.

## Notes

- The reply does not repeat the code, so it cannot be bound to it.
- No reply with a history is known: the found reply is synthetic, in the layout the tracking page's
  script reads, and the example code is no longer held. A date is read with its day first or its
  year first, with or without a time, and kept as a wall clock. The rows are put newest first
  whichever order they come in.
- Its messages carry no codes and none of its wordings is known, so only the shared wording rules
  stage them; one they do not know leaves the status unknown.

## Links

Its tracker takes codes only through the page's script, so no address opens one shipment.

## Testing

Set `MR_COURIER_AL_TRACKING_NUMBER` outside the repository for a code with a history and run
`npm run test:carriers:live -- carriers/mr-courier-al`. The not-found check asks an invented code,
or `MR_COURIER_AL_UNKNOWN_NUMBER` when set.
