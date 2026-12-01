# Interstate Express Messenger Service

Interstate Express Messenger Service is a courier in Denver, Colorado. Its tracker is its account on
e-Courier, a courier dispatch software, at iexdenver.e-courier.com. The tracker's contact details match its
site, iexdenver.com. The adapter reads an order's history from that tracker.

## Retrieval

The e-Courier reader of [ProMed Delivery](../promed-delivery/README.md) reads the tracker with this
courier's account: the address its tracking links open, then the page's Quick Track form, whose "No orders
found for selected criteria" is the not-found answer. Only details naming the whole number asked are read,
and their clocks stay the courier's wall clocks.

## Numbers

No public page shows a Interstate Express Messenger Service order number, and plain digits are shared by
other carriers, so there is no rule: an order is tracked with Interstate Express Messenger Service chosen,
or from a link to its tracker, which carries the number in its `Tracking` parameter.

## Testing

```sh
npm run test:carriers:live -- carriers/interstate-express-messenger-service
```

`INTERSTATE_EXPRESS_MESSENGER_SERVICE_TRACKING_NUMBER` names an order to read; without it, a made-up number
checks the not-found answer.
