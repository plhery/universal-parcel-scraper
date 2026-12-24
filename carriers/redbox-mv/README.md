# Redbox

Redbox, run by RB International in Malé, delivers parcels in the Maldives and ships them from
abroad. Its site is redbox.mv.

## Numbers

No public page shows one of its tracking numbers or states their layout, so there is no detection
rule; the adapter takes 4 to 40 letters, digits and dashes with at least one digit.

## How it works

The tracking page asks `postie.redbox.mv/api/public/tracking?tracking_number=<number>` without a
session and draws the JSON reply: the parcel's number, how it travels, its type, the sender and
consignee with their places, and its log, each entry with a time, wording, a place and public
remarks. The adapter asks the same URL.

A number the tracker does not hold gets HTTP 404 with a JSON message; any other 404 means the
tracker moved and is reported as a transport failure. A parcel without a log is listed without
history.

The log carries no codes; its icons are numbered pictures. The shared wording rules stage it. A time
that states an offset keeps it, one without is a wall clock, and a number counts milliseconds, as
the page's date library reads it.

The sender, the consignee and the consignee's place become the sender, the recipient and the
recipient's address. The sender's place is not kept, nor are the remarks: no reply has shown what
they hold.

## Limitations

No public number is known, so the found fixture is synthetic, built from the layout the page's
script reads; the not-found fixture is the tracker's reply.

## Links

Tracking links carry the number as `tracking_number` on the tracking page. The page has no
number field of its own, so the catalog names no search page.

## Testing

```sh
REDBOX_TRACKING_NUMBER=<number> npx vitest run --config vitest.carriers-live.config.ts carriers/redbox-mv
```

`REDBOX_UNKNOWN_NUMBER` replaces the unknown number the not-found test asks.
