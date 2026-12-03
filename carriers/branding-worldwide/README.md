# Branding Worldwide

Tracks shipments of Branding Worldwide Pty Ltd, founded in 2009, which has its office in Sydney, a
warehouse in Melbourne and offices in China and Hong Kong. It carries door-to-door courier, air and
sea shipments from China and Hong Kong to Australia, and also sells DHL Express services. Basl
Express is its older tracking site. Its site is brandingworldwide.com.au.

## How it works

The tracking page, `track.html?key=<numbers>`, is rendered with one result per number searched in
its script's `resArray`:

1. `direct`: one GET of the page for the number.
2. `retry`: the same read once more after a request fails to reach the site or hangs.

A result with `msg` "0" is a number the firm does not hold. A found one, `msg` "1", carries the
booking reference and its scans in `trackInfo`, base64 of URI-encoded JSON with each scan's
`datetime`, `status` and `location`, which the page decodes and lists newest first. No account,
key, cookie, CAPTCHA or browser is needed.

## Notes

- No found reply has been seen. The adapter reads the layout the page's own script decodes; the
  firm's wordings are unknown, so the shared wording rules stage the scans they read and the rest
  keep no stage.
- The page reads scan times on the browser's clock and names no zone, so a scan time without an
  offset keeps its wall clock.
- A result is taken only under its own booking reference, never another number's.

## Limitations

- The result's reference number, which can be a partner's waybill such as DHL Express's, is not
  kept, and no delivery carrier is named.
- The destination is not kept, and there is no delivery estimate.

## Numbers

Its tracker shows a booking reference of its own and, for shipments handed to a partner such as
DHL Express, the partner's waybill number, which that carrier's rules read. No public page shows
one of its own references or states their layout, so there is no rule.

## Links

Tracking links carry the number as `key` on the tracking page. Basl Express's older page posts
numbers from its form and has no address for one shipment.

## Testing

Set `BRANDING_WORLDWIDE_TRACKING_NUMBER` (and `BRANDING_WORLDWIDE_UNKNOWN_NUMBER` for the
not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/branding-worldwide`.
