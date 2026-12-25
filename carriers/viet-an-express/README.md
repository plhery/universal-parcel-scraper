# Viet An Express

Viet An Express (Việt An Express) sends parcels from Ho Chi Minh City and Hanoi to the United
States, Australia, the United Kingdom, the European Union and Asia. Tracked through the tracking
page on vietanexpress.com.

## How it works

1. `direct`: one GET of `https://vietanexpress.com/tracking-2?tracking_num={number}`, the page a
   tracking link opens. It is rendered on the server and needs no session or credentials.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets
   half of the budget, so the retry fits in the rest.

- The result must name the requested whole air waybill; another number is inconclusive.
- A number Viet An does not hold gets a result block marked `data-trk-status="not_found"` that
  repeats the number beside a placeholder, "Shipment information received". That is not found,
  and the placeholder is no shipment. A block page, a refusal, a rate limit or a redirect is
  never not found.
- Detection does not offer the carrier, so preflight does not ask the adapter.

## Notes

- The page lists Viet An's own rows, then the destination courier's. The adapter merges them
  newest first. Rows carry no code, so their activities are mapped.
- The current stage is the destination courier's newest row once there is one, since the courier
  holds the parcel after the handover: Viet An can write a customs update after the delivery.
  A status the summary sets wins; until then it reads "Updating".
- The summary's destination, `LONDON - United Kingdom`, gives the recipient's town and the country.
- Times are wall clocks at the row's place, returned as `local_time` for the facade to date by
  that place or the destination.

## Limitations

- No estimate seen (the summary reads "Updating"), no service and no proof of delivery.
- The destination courier and its number are not named.

## Numbers

Air waybills are seven digits given in sequence, a shape many carriers share, so no rule claims
them. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

Tracking links carry the number as `tracking_num` on the tracking page.

## Testing

`npm run test:carriers:live -- carriers/viet-an-express`, with `VIET_AN_EXPRESS_TRACKING_NUMBER`
and optionally `VIET_AN_EXPRESS_UNKNOWN_NUMBER` set outside the repository.
