# Highlight Express

Highlight Express shipments are tracked on its own tracker.

Highlight Express International ships balikbayan boxes from the United Kingdom to the Philippines.

## Numbers

No public page shows one of its numbers, so there is no rule. Its form suggests numbers start with
`HL`; the adapter takes 4 to 40 letters, digits and hyphens.

## How it works

The tracking page runs the Order Tracking WordPress plugin. Its script posts the number as
`order_number`, with the action `ewd_otp_get_order` and a nonce the page gives every visitor, to
`wp-admin/admin-ajax.php`, without a CAPTCHA. The adapter reads the nonce from the page, keeps it while
the tracker takes it and reads a fresh one when the tracker refuses it. A lookup that fails to reach the
tracker or hangs gets one more try.

- "There are no order statuses for tracking number:" followed by the number asked is not found.
- An order without statuses has no history yet.
- Another message, such as a refused access, a message or an order for another number, or a nonce a
  fresh page cannot replace, is inconclusive. HTTP 429 is a rate limit, and another HTTP answer an
  unavailable tracker.

## Notes

- The order comes as the plugin's HTML. The adapter reads its statuses, each with its location and time,
  and checks the number when the order shows one under a label naming a number.
- Statuses are names the site keeps, without codes, staged by the shared wording rules.
- The plugin prints a status's time in the site's zone without an offset, so it is kept as a wall clock.
  The site chooses the layout: the adapter reads the plugin's default day-first layout and ISO dates
  with a four-digit year; any other layout is an unreadable reply.
- The order's name, notes, customer and custom fields are not kept.
- No public number is known, so the found reply is synthetic, in the layout of the plugin's templates.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Set `HIGHLIGHT_EXPRESS_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/highlight-express`. The not-found check asks an invented number,
or `HIGHLIGHT_EXPRESS_UNKNOWN_NUMBER` when set.
