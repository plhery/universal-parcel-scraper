# Forex Cargo Australia

Forex Cargo Australia ships balikbayan boxes from Ingleburn, New South Wales, to the Philippines. It shares a
brand with the American [Forex Cargo](../forex-cargo/README.md) but runs its own site and tracker. The adapter
tracks its boxes through the tracking page on forexcargo.com.au.

## How it works

1. `direct`: the tracking page is an Inertia.js page. A `GET /box-tracking` opens a session and names the form's
   token and the page build in its page data. The form then posts the token and the reference's digits, and the
   tracker keeps the box in the session and redirects to the page. A `GET` of the page with the `X-Inertia`
   headers returns its props as JSON, the box among them. A read that fails to reach the site, hangs or meets a
   form or build changed in between is sent once more.

## Notes

- The server sends its certificate without the intermediate that issued it, which Node does not fetch itself, so
  the adapter trusts that intermediate for its own requests.
- History rows carry a date, a time and a status. The times are the office's wall clock and are kept as local
  times; the page does not say whose clock a Philippine row keeps.
- The tracker answers a reference it holds no box under with a flash error and no box, read as not found. Any
  other flash, or none, is indeterminate. A box listed without history rows is known without history.
- The form shows AUS before its field and posts only the digits; the adapter takes the reference with or without
  the prefix.
- The box's origin and destination are not read.

## Limitations

- The only public reference is the one the page names in its history heading before a search.
- The tracker takes the number only from its form, so no address opens one shipment.

## Numbers

A reference is AUS and digits, six in the page's example; the adapter takes up to eight. Detection has no rule:
the prefix is not proof of this tracker. The sample is in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/forex-cargo-au`

The live test reads the page's example box. `FOREX_CARGO_AU_TRACKING_NUMBER` tracks another box, and
`FOREX_CARGO_AU_UNKNOWN_NUMBER` checks the not-found answer.
