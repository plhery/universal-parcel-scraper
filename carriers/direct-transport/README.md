# Direct Transport

Direct Transport is a courier in Wilsonville, Oregon. Its tracker is its account on e-Courier, a courier
dispatch software, at directtransport.e-courier.com. The tracker links its site, direct-transport.com, and
its Seattle branch keeps a second account with the same logo. The adapter reads an order's history from that
tracker, then from its further account dtseattle when the one before has no order under the number.

## Retrieval

The e-Courier reader of [ProMed Delivery](../promed-delivery/README.md) reads the tracker with this
courier's account: the address its tracking links open, then the page's Quick Track form, whose "No orders
found for selected criteria" is the not-found answer. Only details naming the whole number asked are read,
and their clocks stay the courier's wall clocks.

## Numbers

No public page shows a Direct Transport order number, and plain digits are shared by other carriers, so
there is no rule: an order is tracked with Direct Transport chosen, or from a link to its tracker, which
carries the number in its `Tracking` parameter.

## Testing

```sh
npm run test:carriers:live -- carriers/direct-transport
```

`DIRECT_TRANSPORT_TRACKING_NUMBER` names an order to read; without it, a made-up number checks the not-found
answer.
