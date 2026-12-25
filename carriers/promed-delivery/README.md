# ProMed Delivery

ProMed Delivery (Pro-Med Delivery Inc) is a Shelby Township courier making same-day and next-day deliveries
for businesses, healthcare among them, across Michigan. Its site, promeddelivery.com, answers only over plain
HTTP. Its tracker is its account on e-Courier, a courier dispatch software, at promeddel.e-courier.com. The
adapter reads an order's history from that tracker.

## Numbers

The tracker looks up e-Courier order numbers, plain digits of no published length for most couriers. No
public page shows a ProMed Delivery number, and plain digits are shared by other carriers, so there is no
rule: an order is tracked with ProMed Delivery chosen.

## Retrieval

The reader, in [ecourier.ts](ecourier.ts), serves any courier whose tracker is a classic e-Courier account,
`https://<account>.e-courier.com/<account>/home/Wizard_tracking.asp`. The page needs no session, key or
CAPTCHA. It first asks the address the courier's tracking links open, `?UserGUID=&Tracking=<number>`, which
shows an order's details: the clock of each milestone (ordered, ready, dispatched, picked up, delivered),
its activity, newest first, and the order's number. That address shows nothing for a number the tracker
does not hold, so the reader then posts the page's Quick Track form, whose answer says "No orders found
for selected criteria" when nothing matches the number at all.

The search also matches order references, so it can show another order or a list of orders. Only
details naming the whole number asked are read; another order or a list is an inconclusive answer, never
a not-found. The activity is read when the order has one, the milestones otherwise. "Due By" stands in the
place of the delivery until there is one: its day is the expected day, while its hour, in a zone the page
only abbreviates, is not kept. Signatures and other proof taken at a stop keep the stage of the
event before them.

Some couriers keep further accounts on the platform, a branch's or an older brand's, each with its own
orders. The reader asks them in turn, and a number is not found only when none of them has it.

The clocks carry the courier's wall clock, at most with a zone name such as PST, so they stay wall clocks.
The order information gives the signer, the delivery town, the service and the weight, and the note of
a proof taken without a signature says where the parcel was left. The driver's number, the manifest
and the pieces are not read.

The parser test reads a delivered order from an archived page of another e-Courier courier, its number
and town replaced ([fixtures](fixtures/README.md)).

## Links

The site's tracking form opens the tracker with the number in its `Tracking` parameter. The library reads
those links; the adapter still reads only the order whose number the link names.

## Testing

```sh
npm run test:carriers:live -- carriers/promed-delivery
```

`PROMED_DELIVERY_TRACKING_NUMBER` names an order to read; without it, a made-up number checks the
not-found answer.
