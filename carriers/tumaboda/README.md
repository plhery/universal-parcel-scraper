# TumaBoda

Tuma Boda Limited of Nairobi delivers parcels across Kenya and shows the rider's position live. It
is on the Communications Authority of Kenya's register of licensed postal and courier operators.

## How it works

1. `direct`: `GET https://testapi.tumaboda.co.ke/api/embed/track/<code>`, the lookup the tracking page's frame
   (`/embed/track/<code>`) makes. It needs no session or token. The frame's script and the business portal's both
   use this host; `api.tumaboda.co.ke` serves the same route and answers.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is JSON: the delivery's code, its status code, the times of its steps in `timeline`, a live ETA, the
  rider, the proof of delivery, the package and its pickup and drop-off. When the reply names a code, it must be
  the one asked.
- A code the tracker holds nothing for gets HTTP 404 with `{"error":"Not found"}`. Only that answer is not found.
  An empty 404 is a path the tracker does not serve. Another 404, a redirect or another error status is a tracker
  out of service; HTTP 403 or a verification page is a challenge, and a reply that is not the expected JSON is a
  schema failure.

## Numbers

No public page shows a whole tracking code. The form's example is a placeholder, so there is no
rule. A code typed as `TB` and digits gets the hyphen of that example back, since the library's
number normalization drops it.

## Notes

- Steps are the frame's own: Order placed, Rider assigned, Picked up and Delivered, each at its time in
  `timeline`. Rider assigned stays registered, as the rider has not collected the parcel yet.
- The delivery's own status code sets its stage and its words; the newest staged step stands in for a code
  without one. Arriving is out for delivery; Cancelled and Not completed are exceptions.
- A time with an offset or in epoch milliseconds is an instant; one without is kept as a wall clock in
  `local_time`.
- The ETA is kept while the delivery is under way. The rider's first name is the courier's once they
  picked the parcel up, but for a delivery that failed or was cancelled, and the drop-off's name the recipient's address. The proof of delivery, the
  package, the pickup place, the positions and the cancellation reason are dropped.
- No public code is known, so the delivery reply is checked against a synthetic reply in the shape the frame's
  script reads, and its time format is not confirmed.

## Links

The tracking page reads no code from its address, so the catalog sends people to its form. The
embed address takes the code in its path, but shows only the frame's map and details.

## Testing

Set `TUMABODA_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/tumaboda`. The not-found check asks for an invented code unless
`TUMABODA_UNKNOWN_NUMBER` names another.
