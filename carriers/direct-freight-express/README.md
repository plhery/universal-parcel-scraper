# Direct Freight Express

The dedicated adapter reads the public consignment status page. Consignments are thirteen
digits, and every public and reader number seen so far begins with 2, 3 or 4. Other carriers share
that shape, so a low rule suggests Direct Freight for it only on lookups from Australia, and
recognition asks its page for such a number in the browser phase, since the page sits behind a
Cloudflare check. Its whole-number tracking link names the carrier too.

HTTP is tried first. A network failure gets one retry; an identified browser challenge can use
the configured TRAWL service. Both paths parse the same shipment identity and history. Rate
limits, malformed pages and definite replies do not launch a browser. The ordinary TRAWL image
is sufficient; no carrier-specific service module is needed.

The page renders desktop and mobile copies of each scan. The parser checks that they agree,
then keeps one complete timeline, depot locations and the stated delivery-estimate day. On the
delivery day the page says "Today by" a time, read as the lookup's day in Sydney, where Direct
Freight is based. An estimate in another form leaves the history and is named in
`unread_estimates`. Scan
item counts distinguish piece deliveries from completed consignments. Scan clocks stay local
because the page gives no offset. Capped histories stay incomplete. The recipient's authority to leave, recorded
before the pickup, moves nothing and takes no stage: the consignment keeps the stage of the scan
before it. Pickup and delivery
addresses, item counts and proof-of-delivery controls are omitted.

The dispatch API requires an account's key and account number. The adapter uses the public
tracking page, without account access.

Run the opt-in live test with `DIRECT_FREIGHT_TRACKING_NUMBER` and `FLARESOLVERR_URL`:

```sh
npm run test:carriers:live -- carriers/direct-freight-express
```
