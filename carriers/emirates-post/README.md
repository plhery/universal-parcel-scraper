# Emirates Post

Tracks postal S10 items, including inbound mail, and thirteen-digit domestic items through
the official public tracker. An identifier is confirmed only by a matching tracking reply.

## How it works

1. `direct`: one GET of the single-item page `all-services/track-a-package/step-two?q=`, whose
   server-rendered Next.js data carries the history. The site answers visitors in the UAE. Anywhere
   else its firewall answers HTTP 403 with "We are experiencing heavy traffic", a real browser
   included, so a host abroad needs a UAE exit for `www.emiratespost.ae`. A page is about 25 KB
   compressed.
2. `trawl`: the same page in the optional TRAWL browser, when the request is refused or fails. It
   clears Cloudflare's check when the site shows one, and does not get past the country refusal.
   The reCAPTCHA on the page's search form is left alone: the history does not wait on it.

Both the page query and its one result must name the whole requested identifier. Verification and
rate limits stay distinct from the page's explicit not-found response. Recognition is browser-only
and opt-in. Enabled universal providers remain available.

## Numbers

Detection names Emirates Post for the parcels, EMS, registered and tracked-letter items it
issues: `C`, `E`, `L` or `R` first, `AE` last and a passing check digit. Its tracker relays the
destination post's events of an item sent abroad, such as import customs and the delivery depot.
Its other `AE` codes stay with the generic postal carrier and are offered for browser
confirmation. Shared domestic digits remain unclaimed without an explicit carrier or tracking
link.

## Notes

The page's order is retained across offices with different clocks. Naive timestamps keep their
wall clock; an explicitly named UAE city also gets a deduced Dubai instant with its place basis.
Foreign and unidentified offices keep local time; the shared dater gives such a scan its
neighbours' zone, else the UAE's. An offset the source states is preserved.
The destination country comes from the wording that ends with where the item is sent ("Shipped
to", "Arrived at"), when it names a country rather than a city.
Emirates Post adds its own record of a delivery abroad (`CLC12`) days after the destination post's
(`P-53`), at the same second and without a place. It is left out beside the scan it repeats.
The sender's and the receiver's names are read when the page gives them. Contact numbers, reference
fields and event links are omitted.

The Android app (`ae.emiratespost.retailapp`) has a guest `TrackAwbDetails` route on
`box.emiratespost.ae`. Its configuration requires Firebase App Check before it issues a key;
that install state is not needed for the anonymous browser page. The documented business
tracking API requires customer credentials.

## Testing

Set `EMIRATES_POST_TRACKING_NUMBER` and optionally `EMIRATES_POST_UNKNOWN_NUMBER` and
`FLARESOLVERR_URL`, then, from a UAE address, run
`npm run test:carriers:live -- carriers/emirates-post`.
