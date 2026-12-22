# APG eCommerce Solutions

The adapter reads the server-rendered result page of APG's
[public tracker](https://apgecommerce.com/track/). The tracker needs no session or secondary
input. The page's heading must repeat the whole fourteen-digit APG reference. Merchant order
references and partner barcodes stay with provider fallback.

The timeline gives each scan APG's wording, a country code and a clock labelled GMT, which the
adapter keeps as that instant. Who signed for a delivery is also given as `signed_by`. A scan
whose wording holds markup, a link, an email address or a code is left out, and the history is
then marked incomplete so enabled providers can fill it, as it is when the count above the timeline
names more scans than it lists; a place that is not a country code is left out of its scan. An
attempt or return in progress can precede a later delivery. A wording without a stage that names a
door, a number or a person, such as "Left at door 12B", leaves the stage to the scan before it. The
status chip and the local-carrier box, which names only a country, are not read. The box beside
the status gives the delivery's day and clock once delivered; any other text there is named as
an unread estimate.

The notice that no tracking information matches the reference is the missing parcel only when it
repeats the requested reference; "Something went wrong" is inconclusive. Unavailable pages and
verification refusals keep their own failure kinds. A network failure can be retried within the
lookup budget.

Supply `APG_ECOMMERCE_TRACKING_NUMBER` and optionally `APG_ECOMMERCE_UNKNOWN_NUMBER` outside
the repository and run:

```sh
npm run test:carriers:live -- carriers/apg-ecommerce/adapter.live.test.ts
```
