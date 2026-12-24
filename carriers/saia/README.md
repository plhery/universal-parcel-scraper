# Saia

Tracks freight through the service behind Saia's public tracker. The adapter opens a fresh
tracking session, then sends the encrypted PRO with the session's XSRF cookie and the shared API
and cipher keys published in the tracker's script. No customer account is used. A failed
connection gets one more attempt within the lookup budget.

The service also asks for a Cloudflare Turnstile pass. The tracker solves a challenge for the
`track_lookup` action, trades its token at `/api/v1/users/turnstile/validate` for a temporary
token, and sends that in a `TurnstileTemporaryToken` header. Without it the details request gets
HTTP 401, which the adapter reads as a challenge. The browser service then opens the tracker's
details page for the PRO, clicks the widget's checkbox when it waits, and hands back the page's own
details request, bound to the whole PRO by opening its sealed parameter with the shared key. The
plain request stays first, so the browser is needed only while Saia asks for the pass.

The reply must name the requested PRO. Only the service's missing-shipment notice for that
PRO is not-found. Its notice that a PRO it holds is not available, which old PROs get, stays
indeterminate. Challenges, firewall blocks, rate limits and malformed replies stay separate.

Scan clocks have no offsets and remain local. The shipment's status can be newer than its
history. The adapter keeps terminal locations, the estimate and weight, the consignee's name and
address, the shipper's name, and once the freight is delivered its day and hour, which the history leaves out, and the signature. It excludes the
shipper's address, document links and driver details.

## Numbers

A Saia PRO is eleven digits. Saia's tracker calls a twelfth digit a check digit and leaves it
off when it searches, and the service refuses twelve digits, so a twelve-digit input is looked
up as its first eleven and the result names those as the canonical number. On every public
twelve-digit PRO the eleventh digit is 0 and the twelfth is the remainder of the first ten
divided by seven; Saia does not publish that, so the `saia` checksum checks only that form.
`saia-1` suggests Saia at low confidence for twelve digits that pass it, as one of several
twelve-digit carriers. Eleven digits are not distinctive, so no rule claims them.

Recognition answers only for eleven digits. Saia never sees the twelfth digit, so a reply cannot
bind a twelve-digit number, and the check digit alone does not make it Saia's. Preflight does
not ask Saia about one; the user picks Saia from the suggestions. Recognition stays on plain
HTTP, so it confirms nothing while the service asks for the Turnstile pass.

## Limitations

Saia's firewall refuses some networks and browser clients. Those failures can pass to enabled
universal providers. The service also warns against unauthorized API access; the adapter uses
the public tracker's request and shared keys. Without the browser service, a lookup ends at the
Turnstile challenge.

## Live test

Set `SAIA_TRACKING_NUMBER` and `FLARESOLVERR_URL` outside the repository and run
`npm run test:carriers:live -- carriers/saia/adapter.live.test.ts`.
`SAIA_UNKNOWN_NUMBER` optionally checks an unknown PRO.
