# ADEx

ADEx parcels are tracked through the lookups its tracking page makes.

ADEx, Albanian Delivery Express sh.p.k. of Tirana, is an Albanian courier for letters, documents
and parcels: express and economy rounds within a city, and point-to-point and door-to-door
delivery between cities through its agencies.

## Numbers

Its tracking page finds a shipment by its POD code and takes several codes at once. No public
page shows a whole code or its layout, so there is no rule.

## How it works

1. `direct`: one `GET https://adex.al/gjurmo/`, whose script settings carry a WordPress nonce
   (`security`) the page gives every visitor. Then two `POST https://adex.al/wp-admin/admin-ajax.php`
   with `action=adex_backend_call`, the code as `pod_codes[]` and the nonce, as the page's script
   sends them: `job=adex_verify_pod_ids` checks the code, then `job=adex_get_order_history` returns
   its history as JSON, a row per step, newest first: the time, the agency, the wording and a status
   code.
2. `retry`: all three requests once more, with a new nonce, when one fails to reach the site or
   hangs. The first try gets half of the budget, so the retry fits in the rest.

- A code the tracker does not hold gets no rows, read as not found. The check accepts such a code
  too.
- A refused check, a history answer with `success` false, or rows only for another code are
  inconclusive. WordPress's `-1` for a stale nonce is inconclusive too.
- HTTP 429 is a rate limit, another 403 or a bot check a challenge, and a redirect, a 404 or
  WordPress's 400 a moved route.
- Recognition makes the same requests.

## Notes

- The page's script translates eleven status codes; they stage the steps. `PAID` moves nothing, and
  a step with another code is staged by its wording.
- A step's time without an offset stays a wall clock, as the page shows it.
- The delivery estimate the page shows is named, not read: no reply has shown how it is written.
- No public code is known, so the found reply is synthetic, in the layout the page's script reads,
  and no rule offers ADEx.

## Links

The page looks up a code given as `track_id` in its address,
`https://adex.al/gjurmo/?track_id={code}`, and a pasted link is read there.

## Testing

Set `ADEX_AL_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/adex-al`. The not-found check asks an invented code, or
`ADEX_AL_UNKNOWN_NUMBER` when set.
