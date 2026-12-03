# Jańa Post

Jańa Post is a Kazakh delivery company for marketplace orders, with more than a thousand branches
across Central Asia.

## Numbers

Its tracker takes the order's track code. No public page shows a Jańa Post code, so there is no
rule.

## Retrieval

The adapter posts the code, upper-cased, to `api2.janapost.kz/service/public/order_history` as the
tracking page does, without a session. The reply's order status says `NOT_FOUND` for a code it does
not hold, which the adapter reads as not found. An order still on its way to the warehouse has no
history, and the page shows none for it. A tracked order's rows carry a message and a time.

The adapter keeps each row's message and time and drops the rest of the row. The shared wording
rules stage the messages. A time without an offset is kept as a wall clock.

## Limitations

No public code has shown a tracked order's reply, so the found layout follows the page's script and
the fixture is synthetic.

## Links

`janapost.kz/en/track-order?code=<number>` looks one number up (also under its other languages), and
the library reads the number from that address.

## Testing

```sh
JANA_POST_TRACKING_NUMBER=<code> npx vitest run --config vitest.carriers-live.config.ts carriers/jana-post/adapter.live.test.ts
```
