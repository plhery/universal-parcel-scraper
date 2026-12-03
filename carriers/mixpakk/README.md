# Mixpakk

Mixpakk parcels are tracked on its own tracker.

Mixpakk Kft. (brand MXP) is a parcel courier in Budapest for web shops. It delivers across
Hungary and also runs pallet transport, export and fulfilment. Its site is mixpakk.hu.

## Numbers

No public page shows a Mixpakk parcel number or its layout, so there is no rule.

## How it works

The tracking page at mixpakk.hu posts the parcel id alone, as `packageID`, to
`apps.mxp.hu/nyomkovetes/query.php`, without a session or CAPTCHA. The service answers JSON: the
parcel's statuses, each with its wording and its time in milliseconds since 1970, or the message
the page shows. The adapter reads the statuses newest first. A lookup that fails to reach the
tracker or hangs gets one more try.

- The message "A megadott fuvarlevélszámon nem létezik küldemény" ("no shipment exists under the
  given waybill number") is not found.
- An empty list of statuses is no history yet.
- Another message is inconclusive. HTTP 429 is a rate limit, and another HTTP answer an
  unavailable tracker.

## Notes

- Statuses carry no code and their wording is Hungarian, which the shared wording rules do not
  stage, so a parcel's stage stays unknown until real replies give a status map.
- A status's time is kept as the instant it states. The page subtracts the browser's UTC offset
  from it before showing it in the browser's zone.
- The reply does not repeat the number, so the adapter cannot check that it describes the parcel
  asked for.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers Mixpakk.

## Links

The tracking page opens numbers from its `package` or `q` parameter.

## Testing

Set `MIXPAKK_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/mixpakk`. The not-found check asks an invented number, or
`MIXPAKK_UNKNOWN_NUMBER` when set.
