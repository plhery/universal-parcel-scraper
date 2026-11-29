# CallCourier

CallCourier is a Pakistani courier that delivered cash-on-delivery parcels for online shops
between its city branches. PostEx took it over: Call Courier's tracking page now announces
"Call Courier is now PostEx!" and sends readers to PostEx's, and PostEx's tracker knows Call
Courier's consignment numbers. So `tracking.adapter` is `postex` and there is no adapter here.
See [PostEx](../postex/README.md) for how it works.

- The `callcourier` id is kept for detection, display, search by either name and stored parcels.
  Merging it into `postex` would be a data migration with no gain for readers.
- The tracking link and the canary point at PostEx's page. A pasted link to Call Courier's old
  page, `callcourier.com.pk/tracking/?tc={number}`, still reads as CallCourier's.
- `statuses.json` keeps the wording Call Courier's own tracker used, which universal providers
  may still report.

## Numbers

Archived lookups on Call Courier's tracking page show fourteen digits starting with 10.
Fourteen digits are a shape many carriers share, so no rule claims it.

## Limitations

PostEx's tracker knows older Call Courier consignments without their scans, and some not at all.
Call Courier's own `GET https://cod.callcourier.com.pk/api/CallCourier/GetTackingHistory?cn={number}`,
which a public plugin uses, still answers without a key, but its rows carry the consignee's
fields and it answers an unknown number with the same error as a failure, so it is not used.

## Testing

```sh
npm run test:carriers:live -- carriers/postex
```
