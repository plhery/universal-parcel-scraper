# G.L.E.

G.L.E. parcels are tracked on its own tracker.

G.L.E. (Grupo Logístico Especializado S.A.S.), in Bogotá, is a Colombian logistics company that
carries parcels, documents and bulk loads across the country for corporate customers, alongside
e-commerce and international shipping. Its site is glecolombia.com.

## Numbers

Its guide numbers are digits. The one public guide, in a search engine's copy of its tracker's page,
has eleven digits. Eleven digits are a shape many carriers share, so no rule claims it.

## How it works

The tracker is the guide page of G.L.E.'s aGiLE platform, which reads the guide number from its
address as `guia`, without a session or CAPTCHA, and renders the guide on the server. The adapter
opens it and reads the guide's number, details and scans: code, state, detail and time. A lookup
that fails to reach the tracker or hangs gets one more try.

- "No existe o no se encuentra la guía" is a guide the tracker does not hold: not found.
- A guide page without scans has no history yet.
- A page for another guide is inconclusive. HTTP 429 is a rate limit, and another HTTP answer,
  such as a redirect to the login, an unavailable tracker.

## Notes

- A scan's description is its state, then its detail. The detail drops the customer's document
  reference that some details start with.
- An arrival at a platform comes under the created shipment's code, so its detail stages it
  before the code does. Novelty rows (N codes) are staged by the shared wording rules.
- Scan times are a 12-hour wall clock and are kept as such. A scan dated before the guide's
  creation day is a stray row and is left out.
- The committed date is the expected delivery until the parcel is delivered or scanned past that
  day. The destination is the recipient's town. The partner's number after its name in the header
  is the delivery number; the partner is not in the catalog, so it is not named. The scanned
  proof and a linked solution guide are not kept.
- The found page is the public guide's, with the customer's document reference and the proof
  link replaced.

## Links

Tracking links carry the guide number as `guia` on the guide details page of its aGiLE platform.

## Testing

Set `GLE_COLOMBIA_TRACKING_NUMBER` outside the repository for a found guide and run
`npm run test:carriers:live -- carriers/gle-colombia`. The not-found check asks an invented
number, or `GLE_COLOMBIA_UNKNOWN_NUMBER` when set.
