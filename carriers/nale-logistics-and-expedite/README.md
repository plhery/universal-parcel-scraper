# Nale Logistics & Expedite

Nale Logistics & Expedite is a courier in Memphis, Tennessee. Its tracker is its account on e-Courier, a
courier dispatch software, at nale.e-courier.com. The tracker carries the logo of its site,
nalelogistics.com. The adapter reads an order's history from that tracker.

## Retrieval

The e-Courier reader of [ProMed Delivery](../promed-delivery/README.md) reads the tracker with this
courier's account: the address its tracking links open, then the page's Quick Track form, whose "No orders
found for selected criteria" is the not-found answer. Only details naming the whole number asked are read,
and their clocks stay the courier's wall clocks.

## Numbers

No public page shows a Nale Logistics & Expedite order number, and plain digits are shared by other
carriers, so there is no rule: an order is tracked with Nale Logistics & Expedite chosen, or from a link to
its tracker, which carries the number in its `Tracking` parameter.

## Testing

```sh
npm run test:carriers:live -- carriers/nale-logistics-and-expedite
```

`NALE_LOGISTICS_AND_EXPEDITE_TRACKING_NUMBER` names an order to read; without it, a made-up number checks
the not-found answer.
