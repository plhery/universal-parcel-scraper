# Thailand Post

Tracks Thailand Post's S10 numbers ending in `TH`, domestic and outbound international,
through the JSON service behind the official tracking site, `track.thailandpost.co.th`.
No key, session or browser is needed.

## How it works

1. `direct`: `POST https://trackweb.thailandpost.co.th/post/api/web/getMailing` with the
   site's own payload for one number. The site encodes the body as base64 of a JSON
   envelope cut into nine parts, followed by a base64 index of each part's position and
   length. The encoding has no key, and the service accepts the parts in order.
2. `mirror`: the same request to `trackweb2.thailandpost.co.th`, the site's other host,
   after a network failure or HTTP 405, 408, 429 or 5xx without `Retry-After`, while a
   second of the budget is left. A requested pause ends the lookup on either host.

## Notes

- The reply is a map keyed by the numbers asked for. It must hold exactly the requested
  key, and every scan must name that number in `mailingNo`, its prefix and its suffix.
- `null` under the key is the site's answer for an unknown number. A reply keyed by another
  number is a different shipment, and one without the key a refused request, never
  not-found. HTML, and a refusal that mentions verification, a captcha or API
  registration, are challenges; one that says too many requests is a rate limit.
- A rate limit stays one even when its page says access is denied. On other error
  statuses only an interactive check's page is a challenge.
- The payload's `checkBot` must be `"1"`; without it the service answers with an empty key.
- `createDate` is epoch milliseconds. Thai scans are instants and keep `+07:00`. Scans a
  foreign post relays by EDI (portal `99999`, outlet type 25, item flag `EDI`, office
  `International (<country>)`) hold that post's wall clock stored as if it were Bangkok
  time: Japan Post's own record of an inbound item and Parcelforce's of an outbound one
  matched them on the clock, not the instant. They stay in `local_time` without an offset,
  and a history that mixes both keeps the service's order, newest first. The office of the
  scans at the inward office of exchange names the country the item is sent to.
- Stages come from the scan code, which follows the UPU EMSEVT events in the site's status
  table. A final delivery reads its delivery result: `S` is the addressee's delivery and `L`
  the sender receiving a returned item. The utility code takes its delivery result's
  meaning, so it is an unsuccessful delivery only in the unsuccessful status group. Other
  codes go to the shared wording rules, then to the status group for the last mile and
  for unsuccessful deliveries. The delivered group also holds the COD payment to the
  seller, so it settles nothing.
- The contact-recipient scan is the delivery officer's call, and the COD payment to the
  seller follows the delivery. Both keep the stage before them. The call keeps the service's
  words, which mask the recipient's phone number, and the payment's office is not a location.
- `delivered_at` is the newest final delivery to the addressee, never a later call or
  payment.
- `statusMap` in [status.ts](status.ts) answers the app's review queue by scan code. It
  leaves the call and the COD payment without a stage on purpose; a final delivery, a
  utility row and other codes depend on the rest of the scan, so it does not answer them.
- The addressee's name is read into `receiver_name`, their postcode into `receiver_address`, and the
  name a final delivery to the addressee records into `signed_by`, with the taker's relation in
  brackets. An address can stand before that name, closed by `///`, and is left out. The scan that
  takes the item out for delivery adds the delivery officer's name and phone in brackets, and the
  newest scan that has them gives `courier_name` and `courier_phone`, until the item moves on. The
  sender's name is `sender_name`. Both parties' phones, the signature and photo, the office phone and
  staff identifiers are not read. The signature and location endpoints are not called.
- A Thai scan keeps its office's coordinates as its point. A final delivery's are left out: they
  can be where the item was handed over. The weight is the newest scan's, in kilograms; the scan of
  a bulk sender's posting can hold grams, so a figure over a hundred is not read.
- The destination country is the inward office of exchange's, else the one a scan states.

## Mobile app and other routes

The Android app `com.abs.trackandtrace` posts to `/post/api/android/...` routes on the same
host. Its tracking call needs a `token_web` the server pushes to the device after
`api/mobile/requestTokenWeb`, a per-device session; without one the reply is empty, and a
made-up one is refused with a request to register for the API. The public
`trackapi.thailandpost.co.th` API issues a token per registered user. Neither is used.

The site bundle includes a Cloudflare Turnstile component and sends `turnstileToken: null`;
no page renders it. Enforcement would surface as a challenge, not as not-found.

## Limitations

- History expires within months, and an expired number gets the same `null` as an unknown
  one.
- Items other posts issued (other suffixes) are served by the same endpoint for their Thai
  leg, but detection does not route them here.
- No delivery estimate.

## Testing

`npm run test:carriers:live -- carriers/thailand-post` sends a well-formed unknown number.
Set `THAILAND_POST_TRACKING_NUMBER` to a real number to read one history.
