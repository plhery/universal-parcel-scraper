# Tonse Supply Chain

Tonse Supply Chain (TSJY, 通世集运) consolidates parcels in its warehouse in Kunshan, near Shanghai, and sends them
abroad on a line such as 17FEIA's. Tracked through the lookup the order search on its site makes.

## How it works

1. `direct`: one `POST https://www.tsjy56.com/oms/api/v1/public/track/query` with
   `{"nos":["…"]}`, as the site's order search sends it to open an order's history. It needs no
   cookie, token, key, account or browser. The JSON reply holds the order's number, the line's
   number (`channelNo`) and every row: TSJY's own warehouse steps in Chinese and the line's rows
   in English.
2. `retry`: one more try when the request fails to reach the site or hangs. The first try gets
   half of the budget.

- The search also finds an order by its line's number, so the order counts only when its own
  number is the one asked.
- An empty list is the unknown-order answer, which the page shows as 未找到相关的轨迹信息. A
  refusal (`errcode` other than 0), an order whose own lookup did not succeed and an order
  without rows are inconclusive.
- Then the phone page's `POST …/public/order/query`, with the same body, gives the order's card: the country the
  parcel goes to, in Chinese, and the channel it was booked on, which is the service. The card is optional: it gets a
  short part of the budget, and the history stands without it. The card's internal id opens the same rows through
  `order/get`, so it is never read.
- Recognition makes the first request alone.
- `channelNo` hands the order to the line that owns it: a 17FEIA number, or another carrier's
  number its high-confidence rule claims. Twelve digits fit several carriers, so they go to
  FedEx only when FedEx's check digit holds and one of the order's rows names FedEx, in English
  ("US, 00000, Shipment information sent to FedEx") or in Chinese (已离开 FedEx 始发地服务站).

## Notes

- TSJY's server stamps its own steps in epoch milliseconds: those are instants, given on Beijing
  time. The line's rows come in whole seconds because TSJY reads 17FEIA's wall clocks as Beijing
  time. That is right for 17FEIA's rows from its warehouse in China up to the export declaration,
  which [17FEIA](../17feia/README.md) writes on Beijing time, so on a 17FEIA line those are
  instants. TSJY keeps the row's place but not the country, state and offset that let 17FEIA's
  own answer date a partner's scan. A place that ends with its country, as `Town (DE)`, still
  dates the scan on that country's clock when it has a single zone, as 17FEIA does. The line's
  other rows keep their wall clocks; the hand-off to `17feia` dates the partner's scans.
- The map names TSJY's steps and 17FEIA's milestones as they read in TSJY's journey: 17FEIA's
  order data, like another line's order in Chinese (已下单), comes while TSJY still holds the
  parcel, and its receipt after TSJY's dispatch is transit. A later carrier's announcement or
  receipt is transit too, China Post's receipt included; China Post's scans in Chinese read as
  China Post's map reads them, UPS's as [UPS's](../ups/relay.ts), and other relayed wording goes
  through the shared rules. The broker's
  "delivered to warehouse" is customs. A line handing the parcel back (包裹已退件) while TSJY's
  order still reads in transit is an exception: TSJY has the parcel back and may send it again.
- The order's submission and the dispatch from TSJY's warehouse carry scan templates, so readers
  outside China get them in their language.
- The line is handed over from its number: `17feia` when the number is one of 17FEIA's order
  numbers, else the one carrier whose high-confidence rule claims it, else nobody. The channel's
  name does not name the delivering carrier (an EU DHL channel can end with DPD Germany), so it is
  only the service. 17FEIA's own result names its delivering partner.
- A line's estimated departure, 17FEIA's in English or a take-off day in Chinese
  ("预计…航班起飞"), is no scan, so the adapter drops it with rows dated after the read and
  repeated rows. Its delayed flight is no movement: the row keeps the stage of the row
  before it.
- The order's status code is not read: the rows give the stage.

## Limitations

- No delivery estimate, weight, sender or recipient.
- Only TSJY's own order numbers are looked up.
- Whether TSJY relays the delivering partner's scans after 17FEIA's flight has not been seen;
  the line's adapter has them.

## Numbers

TSJY's tracker takes its own order numbers and the numbers of the lines it books parcels on. Its
own numbers are TSJY or CFJY, nine digits and CN: the tracker answers both series as its own
orders, from its Kunshan warehouse. TSJY's number rule makes the ninth digit the S10 check digit
of the eight before it; the rule does not test it, since a new check would need a port in every
consumer. No public TSJY or CFJY number has been found, so the corpus holds synthetic ones.

## Links

`www.tsjy56.com/orderResult.html?nos=` followed by a number opens its history. The search also
takes the numbers of the lines TSJY books parcels on, so the link names TSJY only for its own
numbers.

The site is one page whose 客服中心 section gives the customer-service phone, email and WeChat, so
the help link is the home page.

## Testing

`TSJY_TRACKING_NUMBER=... TSJY_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/tsjy`
