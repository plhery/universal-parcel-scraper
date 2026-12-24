# Courier Express Malta

Courier Express Malta parcels are tracked on its own tracker.

Courier Express Malta Ltd of Sliema stores, packs and delivers online shops' orders across Malta and
Gozo, with cash on delivery and photo proof of delivery. It is on the Malta Communications
Authority's register of postal service providers as Courier Express Ltd.

## Numbers

No public page shows a whole number or its layout, so there is no rule. The adapter takes 4 to 64
letters, digits, hyphens and underscores, as the tracker's search box does; tracking codes keep
their case.

## How it works

Its tracker, `track.courierexpressmalta.com`, is a white label of the Onro delivery platform and asks
the API on its own origin, `/api/v1/customer/order`, with no key, cookie or CAPTCHA.

1. `direct`: up to three GETs, in the order the tracker's own lookups go: the number as the order
   code (`track?code=`), as a delivery link's tracking code (`track?trackCode=`), then as a stop
   link's code (`track-dropoffs?trackCode=`). The next is asked only when one answers not found.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply holds the order, with its Onro status and its wording, and its events, each with a wording
and an instant.

- HTTP 400 with code -400 and "Order not found" from all three lookups is not found. Another refusal
  is inconclusive.
- An order without events, as an on-demand order is, answers its status alone, marked summary only.
- HTTP 429 is a rate limit, and a redirect, a page that is not JSON or another HTTP answer an
  unavailable tracker.

## Notes

- The order's Onro status sets its stage, by the statuses the tracker's script names. A status it
  does not name leaves the stage to the events, read by their wording.
- The order must carry the number asked, as its order code or its tracking code. A stop's code is
  not repeated in the reply, so a stop lookup is taken as it comes.
- Texts are asked in English.
- The driver's name and phone are read from the round on, as before it the driver is the one who
  collects. The pickup's name is the sender, and a single stop's name and address are the recipient's.
  Their phones, the pickup's address, the driver's position, the time estimate and the proofs of
  delivery are not read.
- No public number is known, so the found reply is synthetic, in the layout the tracker's script
  reads, and no rule offers Courier Express Malta.

## Links

`track.courierexpressmalta.com/<number>` opens one delivery; the tracker also takes `/d/<number>`
for one stop.

## Testing

Set `COURIER_EXPRESS_MALTA_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/courier-express-malta`. The not-found check asks an invented
number, or `COURIER_EXPRESS_MALTA_UNKNOWN_NUMBER` when set.
