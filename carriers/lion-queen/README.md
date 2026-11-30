# Lion Queen

Lion Queen (威狮国际) is a Shenzhen cross-border forwarder running air lines from China, France among
them, and handing parcels to the destination's carrier. Its site is lionquexpress.com. The adapter
reads its tracker for the numbers it answers to.

## How it works

1. `direct`: the site's 查询运单 link opens a tracking page on a bare address,
   `http://120.77.151.112:16832/ws/track/get/query/view`, whose script posts the numbers to
   `POST /ws/track/api/for/company` as `{"orderNumberList": [...]}`. The adapter sends one number
   the same way, with no cookie, key or CAPTCHA. The host answers plain HTTP only.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

- An order answers to the number asked (`searchNumber`), the last mile's (`trackingNumber`), the
  transfer number or the customer's order number. Only an order that answers to the whole number
  asked is read; one for another number is inconclusive.
- The tracker's answer with code 500 and 未找到订单信息 ("order information not found") is a
  not-found. Any other refusal, an empty list, redirects, 404s and browser checks are never read as
  a missing parcel.
- Recognition makes the same lookup.

## Notes

- The record interleaves Lion Queen's own steps (the warehouse, the export declaration, the flight)
  with the destination carrier's rows, which it copies after that country's code: "FR, Votre colis
  est livré …". The code becomes the row's place and the sentence its text.
- Rows are wall clocks with no zone. Colissimo's are on France's clock, which their place gives.
  Lion Queen's steps up to the flight's take-off are on China's, and take the record's origin
  country as their place. The landing and the notice to the customs broker are on the destination's
  clock: on China's, the sample's flight would land four and a half hours after taking off for
  France. They name no place, as a flight may land in a neighbour of the destination, and are dated
  on the destination's zone when it keeps one, with `time_zone_basis` `destination`.
- The page shows its steps in English or Chinese; a step in Chinese shows the page's English. The
  stage comes from [statuses.json](statuses.json), then the shared rules.
- The last mile's number becomes `delivery_tracking_number`. When La Poste's own rule claims it
  whole, as a Colissimo number, the result names La Poste.
- The customer's order number, the transfer number and the record's status code, whose values the
  page does not explain, are not read into the result.

## Limitations

No ETA, weight or service.

## Numbers

ParcelPanel's sample is the Colissimo number Lion Queen handed the parcel to, which belongs to La
Poste's rules. Lion Queen's own numbers have not been seen, so there is no rule and detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.
The gap is declared in [gaps.json](../../core/detection/gaps.json).

## Links

The tracker is on a bare address over plain HTTP, so the catalog opens no carrier page and the
canary checks 17TRACK instead.

## Testing

`npm run test:carriers:live -- carriers/lion-queen` tracks the public sample, or the number in
`LION_QUEEN_TRACKING_NUMBER`, and checks that a string the tracker does not hold, or the number in
`LION_QUEEN_UNKNOWN_NUMBER`, reads as not found.
