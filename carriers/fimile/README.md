# Fmile

Fmile parcels are tracked on its own tracker.

Fmile, based in the Los Angeles area, delivers large and oversized parcels over the last mile in the
United States, many of them cross-border online orders, and hands some to FedEx for the last leg.
Its site is fimile.com.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule. Parcels handed
to FedEx also carry a FedEx number, which FedEx's rules read. The adapter takes 6 to 40 letters,
digits and hyphens, with a digit.

## How it works

The tracking page posts its numbers as JSON, `trackingNumbers`, to
`www.fimile.com/api/website/tracking/query` without a session or CAPTCHA. The adapter posts the
number alone and reads the reply's row for it: each event's type, time and town, state and country.
A lookup that fails to reach the tracker or hangs gets one more try.

- A row with no events is a number the tracker does not hold: not found. The page words it
  "No Tracking Information".
- A row that says the tracker holds the number (`exists`) but lists no events, or only events the
  page hides, has no history yet.
- A reply whose `code` is not 200, or without a row for the number, is inconclusive. HTTP 429 is a
  rate limit, a browser check a challenge, and another HTTP answer an unavailable tracker.

## Notes

- Events carry a type, which the page words in English and `statuses.json` maps to a stage. The
  page reads its freight partner's codes, such as `COB` or a departure that names the service
  centre, as one of its types, and so does the adapter. Each type keeps one English wording,
  although the freight timeline words a few of them differently.
- The page leaves internal events off the timeline, such as a FedEx hand-over or a trunk transport,
  and the adapter drops them too. An event without a type the page knows keeps its own text and is
  staged by the shared wording rules.
- A failed delivery names its reason, such as a bad address, when its code is one the page words.
- An event time with an offset is an instant. A freight event's time comes without one and is kept
  as a wall clock.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers Fmile.

## Limitations

- The delivery's event gives where the parcel was left and who took it. The proof of delivery's
  photos and signature are not read; some are behind the recipient's name and the sender's e-mail.
- The FedEx number the page shows on a return is not read.

## Links

Tracking links carry the number as `trackingNumber` on the tracking page.

## Testing

Set `FIMILE_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/fimile`. The not-found check asks an invented number, or
`FIMILE_UNKNOWN_NUMBER` when set.
