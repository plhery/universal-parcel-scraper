# AbujaErrands

AbujaErrands.com of Wuse, Abuja, picks up and delivers official and business documents in Abuja
and across Nigeria. It is on NIPOST's list of registered courier companies.

## How it works

1. `direct`: `GET https://abujaerrands.com/api/v1/tracking/{number}`, the lookup the home page's tracking form
   makes, with the number's hyphens. No session, token or account.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- A shipment comes back as `data`: the number, which must be the one asked, its `delivery_status` code, the pickup
  and delivery towns, the delivery estimate or the time it was delivered, and `status_timeline`, each status the
  shipment moved to with the time it changed.
- A number the tracker does not hold gets HTTP 404 and `{"message":"Tracking number not found."}`. Only that answer
  is not found. Another 404 is a moved route, HTTP 429 a rate limit, HTTP 403 or a verification page a challenge,
  and a reply that is not the expected JSON a schema failure.

## Numbers

Its tracking numbers have fourteen characters, AE-NG- and eight letters or digits, as the tracker's error message
shows. The library hands numbers over without hyphens, and the adapter puts them back. No public page shows one,
and the example in that message is not a sample, so there is no rule.

## Notes

- Statuses are the codes the page's script colours, staged by the adapter's map; the page shows each code as words,
  and so does the adapter.
- A time with an offset is kept as an instant; one without is kept as a wall clock.
- The delivery's town and state are the recipient's address, as far as the reply gives it. The pickup's are the
  sender's, which the result has no place for, and the remarks a dispatcher writes beside a status change are free
  text that can name people: both are left out.
- No public number is known, so the shipment reply is checked against synthetic replies in the shape the page's
  script reads.

## Links

The form reads the number only from its field, so no address opens one shipment.

## Testing

Set `ABUJA_ERRANDS_TRACKING_NUMBER` and `ABUJA_ERRANDS_UNKNOWN_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/abuja-errands`.
