# Globex Post

Globex Post parcels are tracked on its own tracker.

Globex Post, ТОВ «Глобекс Пост» of Stryi, is a Ukrainian carrier of parcels, documents and mail
from the United States and Europe into Ukraine: it clears them through customs and delivers them to
the recipient.

## Numbers

Its tracking form takes the parcel's tracking number. No public page shows a whole number or its
layout, so there is no rule.

## How it works

The home page's tracking form asks `globexpost.com/tracking/{number}/` for the parcel without a session
or CAPTCHA, and the reply is JSON: the events, each with a time and an action, and a link to pay customs
duties when they are due. The adapter asks the same address. A lookup that fails to reach the tracker or
hangs gets one more try.

- An empty list of events is a number the tracker does not hold: not found.
- A payment link without events has no history yet.
- HTTP 429 is a rate limit, and another HTTP answer, a redirect included, an unavailable tracker.

## Notes

- Events carry no codes, so the shared wording rules stage them. When duties are due the page says the
  parcel is held by customs, so the current stage is customs. The payment link is the recipient's and is
  dropped.
- An event's time without an offset is kept as a wall clock, as the page shows it.
- No public number is known, so the found reply is synthetic, in the layout the home page's script reads,
  and no rule offers Globex Post.

## Links

Its tracker takes numbers only through its form, so no address opens one shipment.

## Testing

Set `GLOBEX_POST_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/globex-post`. The not-found check asks an invented number, or
`GLOBEX_POST_UNKNOWN_NUMBER` when set.
