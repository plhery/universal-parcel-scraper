# Albatomi

Albatomi parcels are tracked on its own tracker.

Albatomi carries parcels between Romania and Italy with its own vehicles, and delivers across
Romania. Its site is albatomi.ro.

## Numbers

No public page shows an Albatomi number or its layout, so there is no rule.

## How it works

The home page's tracking form posts the AWB with the session's CSRF token to `/tracking-awb`,
without a CAPTCHA. The adapter opens the home page for its session and token, then posts the AWB as
the form does. The JSON reply carries the parcel's status as words. A lookup that fails to reach the
tracker or hangs gets one more try, from a new session.

- `success` false with the message "AWB-ul nu a fost găsit." is an AWB the tracker does not hold:
  not found.
- `success` true without a status has no history yet.
- `success` false with another message is inconclusive, and a field the form refuses is invalid
  input. HTTP 429 is a rate limit, and another HTTP answer, such as 419 for an expired session, an
  unavailable tracker.

## Notes

- The page shows the status alone, without a date, so a found parcel is a summary without a clock
  and no history. The shared wording rules stage the status. The reply does not repeat the AWB.
- The reply can carry the position of the vehicle carrying the parcel; it is not read.
- No public number is known, so the found reply is synthetic, in the layout the page's script
  reads, and no rule offers Albatomi.

## Links

The form posts the number with a token, so no address opens one item.

## Testing

Set `ALBATOMI_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/albatomi`. The not-found check asks an invented AWB, or
`ALBATOMI_UNKNOWN_NUMBER` when set.
