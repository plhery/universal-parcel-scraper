# Djoulde Group

Djoulde Group ships parcels between Montréal and Conakry, in both directions, with departures on fixed
days of each month. Its tracking page is [trackingdjouldegroup.com/track](https://www.trackingdjouldegroup.com/track).

## How it works

The tracking page is a single-page app that reads its Supabase project through public functions with
the anon key it ships to every visitor.

1. `direct`: `POST /rest/v1/rpc/get_public_tracking_info` with the number gives the parcel's number,
   current status, creation instant, direction and estimated delivery date; when it names a parcel,
   `POST /rest/v1/rpc/get_public_status_history` gives its status changes, each with the instant it was
   written. No session or account.
2. `retry`: both reads once more after a network failure or a timeout. The first gets half of the budget.

- An empty list from the first function is not found: it is what the page reads before it says no
  parcel matches. A refused key, a missing function and any other error status are an unavailable
  tracker, HTTP 429 a rate limit, a Cloudflare challenge a challenge, and a reply that is not one parcel
  under the number asked a schema failure.
- The parcel's creation is added as the `Créé` change at its creation instant when the history does not
  record it, as the page shows it.
- The direction gives the destination country: Guinea for a parcel leaving Canada, Canada for one
  leaving Guinea.

## Numbers

The page refuses any number other than `DJG-`, the year and four or eight digits, and the app that books
parcels draws the digits at random. Neither the page nor the database finds a number without its hyphens,
so the adapter and the link put them back after DJG and the year (`number.ts`). The prefix is the firm's
own, but no public page shows a number, so there is no detection rule.

## Notes

- The page first calls a `check-rate-limit` function that counts each visitor's lookups and only tells
  the page whether to go on; the functions answer without it, so the adapter skips it rather than spend
  the visitor counter.
- The page also asks `get_public_client_request_tracking`, for a booking request not yet turned into a
  parcel, and `get_public_tracking_details`, for the weight, pieces and contents. Neither changes whether
  a parcel exists or what happened to it, so the adapter does not ask them.
- When a booking request is also filed under the number, the page shows the request's status instead of
  the parcel's history; the adapter reads the parcel's history, which says more.
- The statuses are the ones the page and the agents' app list, in French, as the project stores them.
- No public number is known, so the parcel reply is checked against synthetic replies in the shape the
  page's script reads.

## Links

`trackingdjouldegroup.com/track?q=<number>` looks the number up on load.

## Testing

Set `DJOULDE_GROUP_TRACKING_NUMBER` and `DJOULDE_GROUP_UNKNOWN_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/djoulde-group`.
