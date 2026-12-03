# Meidong International Freight

Meidong International Freight (美东国际货运代理, 深圳市美东国际货运代理有限公司) is a Shenzhen forwarder. The tracking
link on its site, usll56.com, opens its tenant of AU-OPS (乐代), a forwarder platform whose service picks the tenant by
host; the tenant names the firm.

## How it works

1. `direct`: one `GET https://mgdchina.ai-ops.vip/edi/pubTracking` with the number and the tenant's host, as the
   page's own script sends it, with no cookie, session or CAPTCHA.
2. `retry`: the request once more when it fails to reach the service or hangs. The first try gets half of the budget.

## Notes

- The reader, its not-found rule and the platform's vocabulary are [Masspack's](../masspack/README.md); this carrier
  names only its tenant.

## Limitations

- No live sample is known: found orders are checked against the reader's synthetic order. The live check covers the
  route and its not-found answer.
- No place, weight, service or expected delivery; the progress rail and the customer's references are not read.

## Numbers

No public page shows one of its order numbers, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters and digits.

## Testing

Set `MEIDONG_INTERNATIONAL_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/meidong-international`. The not-found check asks an invented number, or
`MEIDONG_INTERNATIONAL_UNKNOWN_NUMBER` when set.
