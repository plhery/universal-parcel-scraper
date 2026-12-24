# swftbox

swftbox, run by swftbox Delivery Services in Dubai, delivers online shops' orders the same day or
the next across the United Arab Emirates. Its site is swftbox.com; its tracker is t2.swftbox.com.

## How it works

1. `direct`: one `POST https://slifer.swftbox.com/graphql` with the tracker's own `OrderBySwftboxTracking` query and the
   id as `swftboxTracking`, as the tracker sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- An id the service does not hold gets the error `order not found`, code `ENTITY_NOT_FOUND`: only that is not found.
  Any other error, or an order under another id, is inconclusive.
- The tracker draws the history rows whose status it titles and the order's first creation row, and skips the others.
  The adapter keeps the same rows under the tracker's English titles and stages them by their status codes. Processing
  gets no stage: nothing on the page places it before or after the pickup.
- The tracker closes a delivered, cancelled or returned order with a notice of its own, read from the order's status.
  The adapter takes that notice and its stage, since a return to the shop has no history row. One notice covers every
  step of such a return: the parcel is returned at the last, `rtoComplete`, and an exception before it.
- A return pickup the shop booked from the recipient is an ordinary trip to the shop, returned once handed back.
- Rows the service dates with an offset are instants. One without keeps its wall clock in `local_time`.
- The delivery estimate is the end of the window the tracker shows for a domestic order still on its way.
- The shop's reference, the partner carrier of an order sent abroad and its link are not read.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the tracker's script reads, and its time format
  is not seen. The live check covers the query and its not-found answer.
- Rows have no place. The recipient's own links open more, such as the address and payment, behind a token the
  adapter does not have.

## Numbers

Its tracker opens ids of eight or ten letters and digits; a piece of a multi-piece order adds a suffix. Other
carriers' rules read such shapes and no public id is known, so there is no rule and detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 8 or 10
letters and digits.

## Links

`https://t2.swftbox.com/<id>` opens the tracker on that order, which it draws in the browser. Recipients get tracking
links by WhatsApp of twelve characters that open their delivery, where they can change the address or pay. These links
work as access tokens, so a pasted link is read only for an order id, eight or ten characters.

## Testing

Set `SWFTBOX_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/swftbox`. The not-found check asks an invented id, or `SWFTBOX_UNKNOWN_NUMBER`
when set.
