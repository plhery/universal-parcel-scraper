# PostPlus

PostPlus parcels are tracked on its own tracker.

## Numbers

PostPlus (Post+ B.V.) is a postal consolidator with its hub near Amsterdam Schiphol. It sorts
cross-border small packets and parcels and hands them to postal operators and other delivery
companies. Its tracking page says its numbers are UPU S10 numbers, two letters, nine digits and two
letters; its examples are issued by Lithuania Post and Uzbekistan Post. Postal detection names the
issuing post for S10 numbers, so no rule claims them. The tracker also finds a parcel by the
sender's number. Its own shipment numbers are `POST` and twelve digits: universal providers name
PostPlus for them and its tracker follows them to delivery, and no other carrier's rule takes the
layout, so `postplus-1` claims it with high confidence.

## How it works

The tracking page asks `post.plus/api/tracking/search?code={number}` over plain HTTP, without a
verification. The service refuses a request that does not come from its own pages, so the adapter
sends the tracking page's address as `Referer`. It asks for the number alone and reads the parcel
listed under it, by its PostPlus, manifest, sender's or delivery carrier's number: the events' times,
codes, categories, wording and places, the destination country and the delivery carrier's number. A
lookup that fails to reach the tracker or hangs gets one more try.

- `[]` is a number the tracker does not know: not found. The page words it "No scans found".
- A parcel listed without events has no history yet.
- A list without a parcel under the number, or with two, is inconclusive. So is a refusal of the
  number (`invalid_code`). `rate_limited` and HTTP 429 are a rate limit. A refusal of the caller
  (`forbidden`), an outage (`not_configured`), a redirect or another HTTP answer is an unavailable
  tracker.

## Notes

- An event's code stages it where the tracking page's script names it. Another code falls to the
  shared wording rules on its message, then to its category. INFO codes and the `Info` category are
  notices, which the page greys out: they keep the stage of the event before them.
- From the first return code on, the page reads every movement as the trip back to the sender, and
  so does the adapter: those events are an `exception`, and the delivery that ends the return is
  `returned`.
- Event times state their offset, which is kept. The page's script also reads a time without one,
  which stays a wall clock.
- The place of the event that puts the parcel in a locker or shop is its `pickup_point`, while it
  waits there and once it is collected.
- `PPLUS` is PostPlus's own hub, which the page names only as a sorting hub, so it gives no place. Nor
  does a pickup point's number alone. A country code is named in English and the page's airports by
  their cities.
- The reply names the delivery carrier and its number. The carrier is named only when the catalog
  knows it by its name or link. The number is kept when it is not the one asked, and then the
  carrier's own rule must claim the whole number too.
- The page's translate link asks again with `lang`, which adds a machine translation. The adapter
  keeps the carrier's own wording.
- The sender's number is read only to find the parcel.

## Links

`post.plus/?tracking={number}` redirects to the tracking page, which looks the number up from its
`code` parameter, so it opens one parcel.

## Testing

Set `POSTPLUS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/postplus`. The not-found check asks an invented number, or
`POSTPLUS_UNKNOWN_NUMBER` when set.
