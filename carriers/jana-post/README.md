# Jańa Post

Jańa Post is a Kazakh delivery company for marketplace orders, with more than a thousand branches
across Central Asia.

## Numbers

A Jańa Post code is `JPP` and ten digits. [MyPoint's tracker](https://mypoint.kz/tracking), another
Kazakh pickup network, says a `JPP` code is Jańa Post's, and Jańa Post's own tracker holds them. That
tracker also takes other track codes, which get no rule.

## Retrieval

The adapter posts the code, upper-cased, to `api2.janapost.kz/service/public/order_history` as the
tracking page does, without a session. The reply's order status says `NOT_FOUND` for a code it does
not hold, which the adapter reads as not found. An order still on its way to the warehouse has no
history, and the page shows none for it. A tracked order's rows carry a message and a time.

The adapter keeps each row's message and time and drops the rest of the row. A sorting centre goes by
its town, which is the row's place. A time without an offset is kept as a wall clock. `Delivered to
branch` is a branch receiving the parcel, which it still has to sort: only the row that puts it on the
shelf makes it ready, and names the pickup point. The status map lists the messages without the names
they carry in 【】, and the shared wording rules stage the others.

The shelf row also gives the branch manager's name and phone, for the recipient to call about the parcel. The words stay as they
are for the parcel's owner; the shared check for private details finds them, so people the parcel is shared with read the
stage and the pickup point without them.

## Limitations

No public page shows a Jańa Post code, so the found fixture is synthetic.

## Links

`janapost.kz/en/track-order?code=<number>` looks one number up (also under its other languages), and
the library reads the number from that address.

## Testing

```sh
JANA_POST_TRACKING_NUMBER=<code> npx vitest run --config vitest.carriers-live.config.ts carriers/jana-post/adapter.live.test.ts
```
