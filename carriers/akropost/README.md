# Akropost

Akropost parcels are tracked on its own tracker.

Akropost is a private postal operator in Bilbao for letters, registered letters, council and court
notifications, parcels and direct mail in the Basque Country, and in the rest of Spain through the
[Hispapost](../hispapost/README.md) network.

## How it works

The tracker is Hispapost's tracking app with Akropost's logo, so the adapter is Hispapost's reader on
Akropost's host and under Akropost's name.

1. `direct`: `GET https://intranet.akropost.com/tracking` for the form's `authenticity_token` and the
   session cookie it is bound to, then a `POST` to the same address with the token and `barcode`, and
   the cookie. No account, key or browser is needed.
2. `retry`: when Akropost cannot be reached or hangs, the lookup starts again with a new page once.

- A known barcode gets a page headed with it, the parcel's current status and when it was set. The
  heading must name the barcode asked.
- An unknown barcode gets HTTP 422: the form again, with a message naming the barcode. Only that
  message is not found. A redirect to the staff sign-in, a 404 or another refusal is not.

## Notes

- The tracker answers from the same records as Hispapost's: it knows Hispapost's barcodes, and no
  public Akropost barcode shows whether Akropost's differ in shape. So the adapter declares no
  recognition and no rule offers Akropost; it answers only numbers filed under Akropost, and its
  answer cannot tell an Akropost parcel from a Hispapost one.
- The page has no history, so the result is one dated status marked `summary_only`, read as Madrid
  time, with Hispapost's status map.
- No public Akropost barcode is known, so the found page is synthetic, in the layout of the host's
  answer for a known barcode.

## Limitations

- Current status only: no history, place, estimate or recipient.

## Numbers

No public page shows an Akropost barcode, so there is no rule.

## Links

The tracker takes numbers only in its form, so the catalog sends people to the tracking page.

## Testing

`npm run test:carriers:live -- carriers/akropost` asks an invented barcode, or
`AKROPOST_UNKNOWN_NUMBER` when set, and with `AKROPOST_TRACKING_NUMBER` set outside the repository
also reads a known parcel.
