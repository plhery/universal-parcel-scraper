# Yishun Supply Chain

Yishun Supply Chain (深圳奕顺供应链有限公司, ESL) is a Shenzhen forwarder with air and sea lines, duties paid to the
door, to Pakistan, Sri Lanka, Bangladesh, the United Arab Emirates, Saudi Arabia, the Philippines and Indonesia, and
imports back to China. Its site, flashexp.com.cn, tracks waybills on its own page.

## How it works

1. `direct`: one `POST https://www.flashexp.com.cn/api/track` with the JSON `{"bills": "{number}"}`, as the site's
   tracking page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- The reply holds one entry per number. A number the firm does not hold gets an error entry saying 查询不到 ("not
  found"): only that is not found. Another error entry, or a reply for another number, is inconclusive.
- A waybill can name a transfer number and a linked waybill with rows of its own, which the page draws above the
  waybill's. The adapter merges both lists newest first and gives the transfer number as the delivery tracking number.
- Rows give no zone and are written in several countries: each keeps its wall clock in `local_time`. No wording of
  the firm's own has been seen, so rows are staged by the shared wording rules.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- The destination is read only when it is a country, and the summary line is not. No delivery estimate, weight or
  delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page reads a number from its `q` parameter and looks it up on load.

## Testing

Set `YISHUN_SUPPLY_CHAIN_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/yishun-supply-chain`. The not-found check asks an invented number, or
`YISHUN_SUPPLY_CHAIN_UNKNOWN_NUMBER` when set.
