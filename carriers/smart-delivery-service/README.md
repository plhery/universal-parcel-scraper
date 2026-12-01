# Smart Delivery Service

Smart Delivery Service is a courier in Brooklyn Center, Minnesota. Its tracker is its account on e-Courier,
a courier dispatch software, at smartdfw.e-courier.com. Both its accounts on the platform carry its logo and
link its site, smart-delivery.com. The adapter reads an order's history from that tracker, then from its
further account benco when the one before has no order under the number.

## Retrieval

The e-Courier reader of [ProMed Delivery](../promed-delivery/README.md) reads the tracker with this
courier's account: the address its tracking links open, then the page's Quick Track form, whose "No orders
found for selected criteria" is the not-found answer. Only details naming the whole number asked are read,
and their clocks stay the courier's wall clocks.

## Numbers

No public page shows a Smart Delivery Service order number, and plain digits are shared by other carriers,
so there is no rule: an order is tracked with Smart Delivery Service chosen, or from a link to its tracker,
which carries the number in its `Tracking` parameter.

## Testing

```sh
npm run test:carriers:live -- carriers/smart-delivery-service
```

`SMART_DELIVERY_SERVICE_TRACKING_NUMBER` names an order to read; without it, a made-up number checks the
not-found answer.
