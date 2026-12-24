# Makizto

Makizto Uganda Limited of Ntinda, Kampala, delivers parcels the same day within Kampala, Entebbe and
Mukono, overnight to Uganda's major towns and within two to three days to remote areas. It is on the
Uganda Communications Commission's [list of licensed courier
operators](https://www.ucc.co.ug/postal-and-courier/).

## How it works

The site's tracking link opens a single-page app that reads the `shipments` row for the number, then
the row's `status_history`, from its Supabase project with the anon key it ships to every visitor.

1. `direct`: one PostgREST read, `GET /rest/v1/shipments?tracking_number=eq.{number}`, with the
   history embedded and the app's anon key. No session or account.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The read asks for what the page shows: the number, the status, the expected delivery day, the
  recipient, the destination, the courier, and each status change with the instant it was written.
  The phone numbers, the sender and the notes staff write are not requested.
- An empty list is not found: it is what the app reads before it says no shipment matches. A refused
  key, a missing table and any other error status are an unavailable tracker, HTTP 429 a rate limit,
  and a reply that is not a list of one shipment under the number asked a schema failure.

## Numbers

The tracker asks for six digits, and the app that books shipments draws them at random, so a rule
would claim any six-digit number. No public page shows one, so there is no rule.

## Notes

- The four statuses, Pending, In Transit, Delivered and Failed, are the ones the app offers its staff.
- The delivery day the page shows is left out; the Delivered status change carries the instant it
  was recorded.
- No public number is known, so the shipment reply is checked against synthetic replies in the shape
  the app's script reads. Not found relies on the tracking page's own anonymous read; if the project
  stopped granting it, every number would come back as an empty list.

## Links

`makizto-track-and-tr-bbgb.bolt.host/#/track/<number>` fills the app's form with the number, and the
visitor then presses Track.

## Testing

Set `MAKIZTO_TRACKING_NUMBER` and `MAKIZTO_UNKNOWN_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/makizto`.
