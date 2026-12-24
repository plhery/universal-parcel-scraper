# Pickup Mtaani

Pickup Mtaani is a Kenyan courier for online sellers, with a network of agent pickup points and
door-to-door delivery.

## Numbers

Its tracker takes a package code, `PUM` and three groups of letters and digits joined by hyphens,
or a tracking id. It matches a code with its hyphens and the case of its last group's letters. The
library keeps tracking numbers in capitals without hyphens, so the code's tracking link, from the
carrier's message, is an optional input that keeps it as written. The public samples are two codes;
there is no rule yet.

## Retrieval

The tracking page asks `api.pickupmtaani.com/api/track/<code>` without a key, and the adapter sends
the same GET for the link's code, else for the number with its hyphens put back. HTTP 404 with
`type: "not_found"` is a code it does not hold; HTTP 409 is a code that matches more than one
package, which stays inconclusive. A code in capitals it does not hold, whose last group has letters,
may have lost small letters: without a link the adapter asks for one, and other sources are asked.

The reply must name the code asked, by its receipt or tracking code; a reply for another package is
inconclusive.

The reply gives the package's service and its rows, each a state, a time and a sentence. The
sentences name the seller, the recipient and riders, and one carries the release code that frees
the parcel at its pickup point; the reply also holds the customer's name and phone. The adapter
words each row as the page words its state, keeps no sentence and drops the release code's row; the
code is the pickup code while the parcel waits at its point. A
state's wording and stage depend on the service, as on the page: `delivered` is ready for collection
at a pickup point and delivered at the door. The pickup point is the receiving agent's business and
area. The seller is the reply's business, and a door-to-door parcel's destination its estate.

Times come as milliseconds since 1970 or as a date string with its offset, so they are instants.

## Links

`new.pickupmtaani.com/track-package?package=<code>` looks one package up; the page also reads a
code given as the whole query. The library reads the number from the first form and keeps the link.
The catalog has no tracking link template, since a link built from the tracking number names the
code in capitals.

## Testing

```sh
PICKUP_MTAANI_TRACKING_NUMBER=<code> npx vitest run --config vitest.carriers-live.config.ts carriers/pickup-mtaani/adapter.live.test.ts
```
