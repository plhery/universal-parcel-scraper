# Rush 24/7 Courier

Rush 24/7 Courier is a courier in Philadelphia, Pennsylvania. Its tracker is its account on e-Courier, a
courier dispatch software, at rush247.e-courier.com. The tracker's contact address is on its domain,
rush247courier.com. The adapter reads an order's history from that tracker.

## Retrieval

The e-Courier reader of [ProMed Delivery](../promed-delivery/README.md) reads the tracker with this
courier's account: the address its tracking links open, then the page's Quick Track form, whose "No orders
found for selected criteria" is the not-found answer. Only details naming the whole number asked are read,
and their clocks stay the courier's wall clocks.

## Numbers

No public page shows a Rush 24/7 Courier order number, and plain digits are shared by other carriers, so
there is no rule: an order is tracked with Rush 24/7 Courier chosen, or from a link to its tracker, which
carries the number in its `Tracking` parameter.

## Testing

```sh
npm run test:carriers:live -- carriers/rush-247-courier
```

`RUSH_247_COURIER_TRACKING_NUMBER` names an order to read; without it, a made-up number checks the not-found
answer.
