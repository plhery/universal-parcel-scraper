# Zhenna Supply Chain

Zhenna Supply Chain (臻纳, ZNGYL) is a Chinese forwarder with a line to the United States, handing
parcels to GOFO. Its site is zhennagongyilian.cn. The adapter reads its tracker's own lookup for
numbers of ZN and twelve digits.

## How it works

1. `direct`: the track form in the site's header opens
   `http://ywjfgj.rtb56.com/track_query.aspx` with the number in `track_number`, a tenant of the
   rtb56 platform whose login is titled ZNGYL; 17TRACK lists 臻纳 at the site's domain. The tenant
   answers the platform's `GET /webservice/Service.ashx` lookup without a cookie or account. The
   adapter sends the same request as [YYpost's](../yypost/README.md), through the module the
   platform's adapters share, with no referring page: the platform answers a bare `null` to one.
   The site's form opens the tenant over plain HTTP; the adapter asks its host over HTTPS, which
   answers with the platform's certificate.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

- Only the entry whose `server_hawbcode` is the whole number asked is read.
- The tracker's unknown-number answer is a not-found. Its "Parameter error" is a schema failure,
  a bare `null` or any other refusal is inconclusive. Redirects, 404s and browser checks are never
  read as a missing parcel.
- Recognition makes the same lookup.

## Notes

- The line's rows state `+08:00` and get their instants. GOFO's rows, which the tracker copies,
  state no offset and keep their wall clocks, so the tracker's order, by wall clock, stands.
- The line's rows carry a code and English and Chinese wording; GOFO's carry English alone. The
  stage comes from the English: [statuses.json](statuses.json), then the shared rules. GOFO's
  "Shipping Label Created" moves nothing.
- GOFO's support line, its phone and email after some rows, is dropped.
- The record gives no channel number for GOFO, so there is no hand-off. A channel number, if one
  comes, is shown as the delivering network's without naming it.
- Who signed is `signed_by` once the parcel is delivered. GOFO's delivered row ends with where the
  parcel was left, such as `Door/Yard`, which is `delivery_note`. The merchant's order reference and
  the proof-of-delivery link are not read.

## Limitations

No ETA, weight or service. GOFO's rows have no instant.

## Numbers

ParcelPanel's sample is ZN and twelve digits, and the tracker answers it. It is one sample, so the
rule is low; recognition asks the tracker, which files the parcel when it knows it.

## Links

`track_query.aspx` on the tracker's host, with the number in `track_number`, reads as a Zhenna
link. The page is plain HTTP, so no portal link is published, and the canary checks 17TRACK
instead.

## Testing

`npm run test:carriers:live -- carriers/zhenna` tracks the public sample, or the number in
`ZHENNA_TRACKING_NUMBER`, and checks that an invented number, or the one in
`ZHENNA_UNKNOWN_NUMBER`, reads as not found.
