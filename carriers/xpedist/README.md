# Xpedist

Xpedist parcels are tracked on its own tracker.

Xpedist is a city courier in Cluj-Napoca, Romania, for documents and parcels, with same-day and
two-hour delivery. Its site is xpedist.ro.

## Numbers

The tracking page's script reads an AWB as XPD and nine Crockford base-32 characters, O read as 0 and
I or L as 1, or as an older code: XPD and the base64 of the order's number. No public page shows an
issued AWB, so there is no rule.

## How it works

The tracking page asks `www.xpedist.ro/api/awb/orderStatus` with the AWB as `awb`, without a session or
CAPTCHA. The adapter sends the AWB as the page reads it and reads the order's status code and its steps:
each step's status code and time. A lookup that fails to reach the tracker or hangs gets one more try.

- HTTP 404 with the tracker's message, "Comanda cu acest AWB nu a fost găsită.", is not found.
- An order without steps has no history yet.
- An order for another AWB is inconclusive. HTTP 429 is a rate limit, and another HTTP answer an
  unavailable tracker.

## Notes

- Steps carry status codes, not wording. Each step is titled and staged as the page reads it, with the
  steps before it: after a pickup the courier rides to the recipient, so it is out for delivery; a return
  after a failed delivery goes back to the sender, an exception until it ends, while one after the
  handover is the Retur Instant service bringing something back. The order's status code sets the parcel's stage.
- The page reads a step's time without an offset as UTC, so it is kept as an instant.
- The sender's name, a firm's without its contact, and the recipient's name and address are result fields.
  A step's place is the pickup or delivery address, which is not kept, nor are the parties' phones and e-mails.
- The page writes the weight and the dimensions without a unit and the delivery's hour without its day, so
  none of them is read.
- The older codes' letters are case-sensitive. A code whose case was lost is put back as the page does,
  group by group, when only one reading decodes to an order number. The tracker may answer such a code
  under the order's current AWB.
- No public AWB is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers Xpedist.

## Links

The tracking page opens numbers from its `awb` parameter.

## Testing

Set `XPEDIST_TRACKING_NUMBER` outside the repository for a found AWB and run
`npm run test:carriers:live -- carriers/xpedist`. The not-found check asks an invented AWB, or
`XPEDIST_UNKNOWN_NUMBER` when set.
