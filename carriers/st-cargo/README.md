# ST Cargo

ST Cargo (广州世拓物流供应链有限公司, Stock Logistics Supply Chain) is a Guangzhou forwarder with lines to the Gulf
states, Iran and Egypt. Its site is stockcargo.cn, whose tracking page is the site's `cargo_tracking` page.

## How it works

1. `direct`: one `POST http://www.stockcargo.cn/index.php?m=content&c=index&a=ajax_cargo_tracking&search_num={number}`
   with an empty body, the request the tracking page makes, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Code 0 with an empty list is the answer for a number the firm does not hold. Any other code is an unfinished lookup.
- The reply names no number: it is the answer for the number asked. Public numbers of other carriers get the empty
  list, so the lookup reads the firm's own shipments.
- Rows are read newest first, each with its text and time. The times carry no zone and are kept as wall clocks.
- The site answers over plain HTTP only.

## Limitations

- No ST Cargo parcel has been seen found under a public number: the found reply is read as the tracking page reads
  it, and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No place, delivery estimate or weight.

## Numbers

No public page shows an ST Cargo number, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Testing

Set `ST_CARGO_TRACKING_NUMBER` (and `ST_CARGO_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/st-cargo`.
