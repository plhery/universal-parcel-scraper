# Movicarga

Movicarga parcels are tracked on its tracker on FarEye.

Movicarga Bajío, of León, Guanajuato, delivers parcels in Mexico and runs last-mile and middle-mile
transport and vehicle rental. Its site is movicargamx.mx.

## Numbers

Its tracker takes a reference number. No public page shows one, so there is no rule; the adapter takes
4 to 40 letters, digits and hyphens with a digit.

## How it works

The Rastrear mi paquete button opens FarEye Canada's public search page with Movicarga's key, the same for
every visitor, which scopes the search to Movicarga's parcels. The adapter makes the page's two requests,
without a session, through the FarEye module E24 shares ([`../e24metro-ca/fareye.ts`](../e24metro-ca/fareye.ts)):

- `GET https://tracking-ca.fareye.co/app/rest/get_universal_tracking_url?encodedString={key}&param1={number}&settingType=BASIC`
  finds the parcel's tracking pages, or answers `NO URL FOUND`.
- `GET https://tracking-ca.fareye.co/app/rest/get_last_mile_and_status_details?url={token}&isReturn=false&isMultiShipment=false&universalTracking=true`
  reads the statuses of the first page.

A lookup that fails to reach the tracker or hangs gets one more try.

- `NO URL FOUND` is the only not-found answer.
- A parcel whose page lists no status has no history yet.
- Statuses for another number, or HTTP 400 for the token, are inconclusive. A refusal or a browser check is a
  challenge, HTTP 429 a rate limit, 503 maintenance, and a redirect or a missing route an unavailable tracker.

## Notes

- The search asks no language, as the button's page does; Movicarga's tracker offers Spanish and English.
  Statuses carry wording only, so the shared wording rules stage them.
- Every status gives its clock in UTC, which the page shows with " UTC", beside Movicarga's own clock; the
  adapter keeps the UTC one. The delivery photos, remarks and internal ids are never read.
- No public number is known, so the found replies are synthetic, in the layout of E24's real replies, and no
  rule offers Movicarga.

## Links

The button opens the search page without a number. The page also looks up a number put in its query as
`param1`.

## Testing

Set `MOVICARGA_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/movicarga`. The not-found check asks an invented number, or
`MOVICARGA_UNKNOWN_NUMBER` when set.
