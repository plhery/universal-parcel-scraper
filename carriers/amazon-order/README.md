# Amazon order

Tracks one parcel of an Amazon order through the link of the Share tracking button in the
Amazon app, on any of Amazon's retail stores. The link opens the parcel's status to anyone who
has it, so no account, session or credential is involved. It works for Amazon's own delivery,
which is otherwise only visible in the buyer's account (see [Amazon Logistics](../amazon-logistics/README.md)).

## How it works

1. `direct`: the link's `shareToken` is the tracking number, and the stored link is rebuilt
   as Amazon's own address for that token on the link's store. The adapter fetches it without
   following redirects and reads the page's `page-state` JSON: `shortStatus`, the
   `exceptionStateIdentifier` that overrides it, the progress bar's milestone and the
   promise line ("Arriving tomorrow", "Delivered 31 October").
2. `retry`: one more attempt after a network failure.
3. `browser`: after Amazon's robot check, the page in the private browser service's browser
   (TRAWL, tier 3). From a server's address Amazon answers more than half of the plain requests
   with its "Sorry" page (HTTP 503), whatever headers they send, and lets the browser through.
   TRAWL's legacy `request.get` and its HTTP tier get the "Sorry" page too.
4. `recheck`: without the browser service, or when the browser met the check too, the same
   request once more 10 seconds later. The check answers a run of requests from one address,
   then lets them through again. A bare HTTP 503, without the check, is asked once more after
   2 seconds: the tracking page answers some requests that way and the next one with the page.

## Notes

- Its name is Amazon in every language. `displayName` stays "Amazon order", the name a carrier
  reported by name is matched against: a provider's "Amazon" is most often Amazon Logistics, and
  this carrier takes no number without its link.

- The page must have been opened with the same token, as its sign-in link shows, or the answer
  is inconclusive.
- The page names a third-party carrier ("Delivery By COLIS PRIVE", "Enviado con Correos
  Express") but never its tracking number. The name becomes `delivery_carrier` when the
  catalog knows the words ending the heading, alone or with the store's country; Amazon's own
  delivery and a seller's name are never one. Without a number there is no hand-off. On the
  South African store "Aramex Australia" is [Fastway South Africa](../fastway-za/README.md), whose
  tracker holds those parcels.
- `catalog.tracking.linkToken` keeps the token from every universal provider: it is the key to
  the page, not a number a carrier prints. Errors carry no request address for the same reason.
- An unknown or expired token is redirected to the order history and its sign-in: the lookup
  is inconclusive (`session_rejected`), not a missing parcel. Amazon's robot check and the AWS
  WAF challenge are challenges.
- `catalog.tracking.refresh` asks a link at most every 15 minutes, and 60 minutes after a failed
  lookup, so frequent checks of a parcel out for delivery don't bring on the robot check.
- A token opens its parcel on the other European stores too, but not on amazon.com, so the
  link's store is kept.
- The promise line ("Arriving tomorrow", "Llega el lunes", "Arriving 4 September - 9 September")
  gives the expected delivery: its day, or both ends of a window. Amazon words it in the page's
  `locale`, relative to the day and without a year, so it is read with the engine's own words for
  the days, weekdays and months of that language (English when the page names none), counted
  from the read's day on the page's `timezone`, or the store's country's when it keeps one clock.
  A day and month is the one nearest the read, so "3 January" read on 30 December is next year's.
  A line that names no day, names one already past or more than two, or whose weekday disagrees
  with its date gives none, and so does a page with an exception or a parcel past delivery.
  Amazon's LOST page withdraws an earlier one, and so do its passed estimate
  (`EDD_IN_THE_PAST_PRE_FRD`), an order late to ship (`SHIPPING_DELAY`) and a parcel late on its way
  (`LATE_LOST_INELIGIBLE`), unless the line names a new day ("Estimated to arrive by 28 December").
  Languages whose months the engine names with digits, as Japanese, are read from the day's marks
  ("12月23日").
- A delivered parcel's line gives the delivery by its day ("Delivered 31 October", "Heute zugestellt"),
  never its time. That day is `last_update_local`, with the clock it is counted on as `timezone`. It
  is read as a promise's day is: "28 December" read in January is last year's. A line without a day,
  with several, with a day still to come or with a weekday alone gives none. The line changes from
  "today" to the date the next day, and from one lookup's language to the next's, so the day is no scan.
- A parcel waiting in a locker or at a pickup point has the status `AVAILABLE_FOR_PICKUP`, while the
  page's progress bar and promise line already say delivered. The status decides, and the text is
  "Ready for pickup" in place of the line. The page doesn't say where the parcel waits.
- A gift's link (`giftView=1&vt=SHARED_GIFT_TRACKING`), which the buyer shares with the gift's
  recipient, opens the same page with `visitTrigger` `SHARED_GIFT_TRACKING`, and stays a gift's.
- The Share tracking button hands out a short link (`a.co/d/…` for amazon.com, `amzn.eu/d/…`,
  `amzn.asia/d/…`, `amzn.in/d/…`), which redirects to the full link. Shop links
  (`core/shopLinks/amazon.ts`) read that redirect without loading it, and give the full link as
  the parcel's `trackingUrl`.

## Limitations

- There are no scans, places or times: the result is a summary, with the promised day or the day of the
  delivery.
- A link stops working some weeks after delivery.
- A page with an exception can have no milestone. When Amazon can't follow the parcel
  (`UNTRACKABLE`), or has no news and only a passed estimate, nothing on it says where the parcel
  is: the result has Amazon's line and code, and no stage.

## Testing

Set `AMAZON_ORDER_TRACKING_URL` outside the repository and run
`npm run test:carriers:live -- carriers/amazon-order/adapter.live.test.ts`.
