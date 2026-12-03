# Line-1 Logistics

Line-1 Logistics is a licensed customs broker and freight forwarder in Perth, Western Australia. It clears imports and
moves sea and air freight, with warehousing and service in English and Chinese. Its site is line-1.com.au, whose Air
Cargo Tracking page looks numbers up on a service at air.line-1.com.

## How it works

1. `direct`: one `GET https://air.line-1.com/api/track?no={number}`, as the tracking page sends it for each line, with
   no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The service answers a shipment with HTTP 200 and anything else with an error the page prints. Only HTTP 404 with
  "未找到该单号，请核对后重试" (number not found) is not found; HTTP 400 with "请输入完整单号" (enter the complete
  number) is a refused number, and other errors are inconclusive.
- The page draws a status above the traces, each trace as `[time] description`. The adapter stages the shipment by
  that status when the shared wording rules read it, and by the traces otherwise.
- A reply that names a parcel or tracking number must name the number asked.
- Traces give no zone: each keeps its wall clock in `local_time`, unless one states an offset.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- Traces name no place. The brand, the second number and the city the page shows are not read: no public reply shows
  what they stand for.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: shipments reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The page reads numbers only from its text box, so no address opens one shipment.

## Testing

Set `LINE_1_LOGISTICS_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/line-1-logistics`. The not-found check asks an invented number, or
`LINE_1_LOGISTICS_UNKNOWN_NUMBER` when set.
