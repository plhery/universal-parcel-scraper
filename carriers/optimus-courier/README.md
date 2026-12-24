# Optimus Courier

Optimus Courier parcels are tracked on its own tracker.

Optimus Courier Logistics S.R.L. is a courier in Bistrița-Năsăud county in Romania that delivers parcels
under its own waybill (AWB) numbers. Its site is optimuscourier.ro.

## Numbers

No public page shows an Optimus Courier number or its layout, so there is no rule. The adapter takes 4 to
30 letters and digits.

## How it works

The tracking page posts the AWB to WordPress's `admin-ajax.php` with the action `awb_track` and a nonce the
page gives every visitor, without a CAPTCHA. The adapter reads the nonce from the page, or from the
LiteSpeed script bundle the page loads, keeps it while the tracker takes it and reads a fresh one when the
tracker refuses it. A lookup that fails to reach the tracker or hangs gets one more try.

- Error 2, "AWB-ul nu a fost gasit.", is not found.
- An AWB without scans has no history yet.
- Another error, or an AWB other than the one asked, is inconclusive. HTTP 429 is a rate limit, and another
  HTTP answer an unavailable tracker.

## Notes

- Scans carry Romanian wording, not codes. Each is staged by its words; the parcel's stage comes from the
  status name, else from the newest staged scan. The page only colours the status badge by its id.
- The page shows the scans' dates as they come, so they are kept as wall clocks. Their layout is not known:
  the adapter reads ISO and day-first dates, and any other layout is an unreadable reply.
- The recipient's town and county are the address: the tracker gives neither a street nor a name.
- LiteSpeed keeps the page and its bundle for a week, WordPress a nonce for about a day, so the cached page
  can give a nonce the tracker refuses, to the adapter as to a visitor. The adapter then asks for the page by
  the AWB's own link with jQuery's `_` stamp, which the cache does not hold: rendered anew, it gives the
  day's nonce.
- No public AWB is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers Optimus Courier.

## Links

The tracking page opens numbers from its `awb_nr` parameter.

## Testing

Set `OPTIMUS_COURIER_TRACKING_NUMBER` outside the repository for a found AWB and run
`npm run test:carriers:live -- carriers/optimus-courier`. The not-found check asks an invented AWB, or
`OPTIMUS_COURIER_UNKNOWN_NUMBER` when set.
