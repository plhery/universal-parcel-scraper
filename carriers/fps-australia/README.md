# Famous Pacific Shipping Australia

Famous Pacific Shipping Australia (FPS Australia) is the Australian arm of the FPS forwarding group: sea and air
freight into Australia, with offices in Melbourne, Sydney, Brisbane and Fremantle. Its site is fpsaus.com.au.

## How it works

1. `direct`: one `POST https://track.fpsaus.com.au/api/track` with `{trackingNumber, customerEmail}` as JSON, as the
   tracking page sends it, with an empty e-mail and no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The tracker takes an FPS job number, a house bill or a container number. The shipment it answers with may carry
  another reference, so the adapter does not compare them.
- Only HTTP 404 with the error code `not_found` is not found. HTTP 409, a reference that matches several shipments,
  is inconclusive. Other refusals and malformed replies are errors.
- The reply lists the route's milestones in order, each marked completed or not. The completed ones with a date are
  the history, newest first; the steps still to come are not events. A shipment with none completed is listed without
  history.
- A milestone date with an offset is kept as an instant. Otherwise it keeps its wall clock, or its day alone, in
  `local_time`. The adapter reads ISO dates and the day-first forms 20/11/2026 and 20 Nov 2026, with or without a
  time; any other form is an error, not a guess.
- Milestones are staged by the shared wording rules. The shipment's status line is the result's status text. The
  estimated arrival, whose form no reply has shown, is named in `unread_estimates` until the delivery.

## Limitations

- No FPS shipment has been seen found: the found reply is read as the tracking page's script draws it. The live check
  covers the route and its not-found answer.
- No weight.

## Numbers

No public page shows an FPS reference, so there is no rule and detection never offers the carrier. The adapter takes
5 to 50 letters, digits, hyphens and slashes, without spaces.

## Links

The tracking page does not read a reference from its address.

## Testing

Set `FPS_AUSTRALIA_TRACKING_NUMBER` (and `FPS_AUSTRALIA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/fps-australia`.
