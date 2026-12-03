# Brics56

Brics56 (金专特快, 深圳市金专特快物流有限公司) is a Shenzhen cross-border line from China to Brazil:
direct flights, duties paid and Brazilian last-mile partners. Its site is in Chinese and Portuguese.

## How it works

1. `direct`: `GET https://www.brics56.com/api/peex.php?lang=cn&no=<number>`, the lookup the tracking page's
   script reads. It relays the 3PE Express ERP behind the site and needs neither a session nor a token.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is `ok` and `results`, one per number asked. A number the tracker holds gets its summary (status and
  newest scan) and its scans, each a wall clock, a wording in Chinese, its English and a place. The result's
  `orderNo` must be the number asked.
- A number the tracker holds nothing for is a result with `ok` false and `msg` "notfound". Only that answer is
  not found. Another message is inconclusive, a redirect or an error status is a tracker out of service, HTTP 403
  or a verification page is a challenge, and a reply that is not the expected JSON is a schema failure.

## Numbers

No public page shows a Brics56 number, so there is no rule.

## Notes

- Scans are read in English, as the page shows them, with the Chinese wording kept beside it; the shared
  wording rules stage them. The newest staged scan leads, unless the summary states a delivery (已签收,
  Entregue or Delivered), which stands.
- A parcel listed without its scans keeps the summary's newest scan; one with neither a scan nor a status the
  library can stage is listed without a history.
- Scan times carry no zone and are kept as wall clocks in `local_time`: the scans come from China and Brazil.
- No public number is known, so the parcel reply is checked against a synthetic reply in the shape the page's
  script reads.

## Links

The tracking page reads numbers from its `no` parameter.

## Testing

Set `BRICS56_TRACKING_NUMBER` outside the repository and run `npm run test:carriers:live -- carriers/brics56`.
The not-found check asks for a public China Post sample unless `BRICS56_UNKNOWN_NUMBER` names another number.
