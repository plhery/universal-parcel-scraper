# dao

Tracks parcels of dao, the Danish home-delivery and daoSHOP network, through the service its
tracking page asks.

## How it works

The adapter first asks `GET https://dao.as/wp-json/dao-wp/v1/track-parcel?barcode={number}&lang=EN`.
The service refuses a request without the page's Turnstile token with an HTTP 403 bot check
(`dao_bot_check_failed`). A configured TRAWL service then opens the English tracking page in a
fresh context. dao's host first answers a fresh context with its own browser check, an HTTP 403
page that solves a proof of work and reloads itself onto the tracking page; the helper waits for
that reload, up to twenty seconds, and types or clicks nothing for it. A check that asks for a
click instead is not answered and ends as a challenge. The page owns its WordPress nonce, timing header and single-use Turnstile token.
The helper waits for the interactive widget and clicks its visible checkbox at most three times,
then captures the whole-number request. It returns selected identity and scan fields without
cookies, tokens or a rendered page. A failed connection gets one HTTP retry within the budget.

A number the service does not know, including a malformed one, comes back as `{"found":false}`,
so it is not found. A known parcel without scans, which older numbers return, has no history. The
reply must name the requested SSCC. A missing route, a rejected request, block pages, HTTP errors
and malformed replies keep their own failure kinds. HTTP recognition never starts browser verification,
so behind the bot check it cannot confirm a parcel. Browser recognition opens the page, unless the
HTTP read met a throttle or a malformed reply, and returns the history it reads. Preflight needs neither
for the SSCCs dao's rule selects.

## Numbers

dao's tracker says its numbers are twenty-digit SSCCs starting `00057`, thirteen digits starting
`7` and the nine-digit code a sender writes on a parcel without a label. The adapter checks an
SSCC's GS1 check digit and sends the other two forms as typed; a reply may name the parcel's SSCC
for them, which becomes its canonical number.

dao issues SSCCs under its own GS1 company prefixes: `5715127` carries one dense serial run across
several senders' parcels, and `5712696` is the prefix of the example in dao's customer
documentation, which the tracker still knows. `dao-1` selects dao for SSCCs under either prefix,
ahead of PostNord's broader rule for Danish SSCCs, which also fits them: PostNord's tracker does not
know dao's parcels, and dao's bot check keeps HTTP recognition from settling the two. An SSCC under
another prefix names whoever issued it, so no rule offers dao for it, and nor does a rule cover the
shorter forms, which many carriers print.

## Notes

Each scan has a clock, an event number, a leg and Danish or English wording. dao numbers events
separately for home delivery and daoSHOP, so the adapter keeps both as `Home/11` and stages the
pair: `Home/11` is a delivery, `Shop/11` an arrival at a terminal. A home delivery's scan carries
its delivered text in the place field. A failed home delivery continues on the `Shop` leg.

The pickup point comes with its address. dao masks the recipient's name and
street, so the result gives the name as masked and the postcode and town. A parcel sent abroad keeps the partner's number as the delivery
tracking number, and the partner when its tracking link names one. The masked
sender and the pickup point's coordinates are not read. While the parcel waits, the
point's `opening_hours`, a span for each Danish weekday such as `08-20`, are `pickup_hours`; a
day written in any other way is unknown.

## Limitations

Browser verification can remain unfinished within its bounded attempts; provider fallback stays available.
The service gives scan clocks without an offset, so they stay local wall clocks. No live reply
carried a partner number, and the thirteen-digit and e-label forms were not checked live.
The business tracking API at `api.dao.as` needs a customer id and code, and the dao app's API at
`apiv2.dao.as` needs a signed-in user's token.

## Links

dao's tracker puts the number in the address fragment, as `#q={number}`, and reads it from there
when the page opens. Older links from dao's own site carry it in the `q` or `stregkode` parameter
of that page, of its English `track-your-parcel` page, of the home page or of the `dao-app` page;
the library reads all of them.

## Live test

Set `DAO_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/dao/adapter.live.test.ts`.
Optionally set `DAO_UNKNOWN_NUMBER` to check a number the service does not know.
