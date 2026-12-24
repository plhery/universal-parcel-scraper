# Rangel

Rangel shipments are tracked on its own tracker.

Rangel Logistics Solutions, founded in Portugal in 1980 as a customs broker, handles customs,
contract logistics, online-shop fulfilment and air, sea and road freight, with offices of its own in
Portugal, Africa, Brazil and Mexico. Its site is rangel.com.

## Numbers

Its tracker takes Rangel's own transport guide numbers or a reference, and gives no layout or
example. Rangel's express parcels travel with Correos Express Portugal, born of its alliance with
Correos Express in Spain, under [Correos Express](../correos-express/README.md) numbers. As FedEx's
partner in Portugal it hands FedEx numbers to [FedEx](../fedex/README.md)'s tracker. No public
Rangel number is known, so there is no rule.

## How it works

The tracking page asks `ShippingServices/api/shipping/GetShippingDetailShortInfo/<number>` on my.rangel.com with
`Authorization: Bearer null`, without a session or CAPTCHA. The reply is the shipment: its state, the carrier that
delivers it with its references, and its history, each row a state id, a time and a platform. The adapter asks the
same and words each state as the page's translation file does. A lookup that fails to reach the tracker or hangs
gets one more try.

- An empty shipment, id 0 and no number, means Rangel holds none. The adapter then asks
  `UtilsService/api/localizar/<number>` as the page does: an empty answer is not found, and FedEx's tracking
  address for the same number hands it to FedEx. Another address is inconclusive.
- A shipment without history rows and without a state that says where it stands has no history yet.
- `hasError`, or a shipment for another number, is inconclusive. HTTP 429 is a rate limit, and another HTTP answer
  an unavailable tracker.

## Notes

- The shipment's state sets the current stage when statuses.json stages it, else the page's delivered step, else
  the newest history row with a stage. Proof-of-delivery, payment, delivery-date and file-note states keep the stage
  before them. States whose meaning is unclear carry no stage.
- Shipments of some integration systems keep a fuller history in
  `api/ExpeditionDetailService/GetExpeditionHistory`, asked by the shipment's ids, which the page shows instead when
  it has rows. The adapter does the same and keeps the shipment's own history when that call fails.
- A carrier named on the shipment, with its number under the carrier-code reference, becomes the delivery partner
  when the catalog tracks that carrier and its rules offer it for the number.
- A time with an offset is kept as an instant, and one without as a wall clock.
- The shipper, the recipient's town and country, who signed and the weight are read under the keys the page shows them
  from. The references and the signatures are left out.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads, and
  no rule offers Rangel.

## Links

Tracking links carry the number in the path after `/track/search/` on my.rangel.com; for a FedEx
number the page opens FedEx's tracker. Links in its notifications carry a hashed code instead and
are not read.

## Testing

Set `RANGEL_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/rangel`. The not-found check asks an invented number, or
`RANGEL_UNKNOWN_NUMBER` when set. Set `RANGEL_FEDEX_NUMBER` to a FedEx number to check the hand-over to FedEx.
