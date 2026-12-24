# Superb Express

Superb Express (SuperB Express International GmbH) is a Frankfurt forwarder for people in Germany sending
parcels home to China: customs-cleared lines for milk powder and groceries, and DHL's economy service to
China. It also sells DHL labels within Germany and to the rest of the EU. Its site is superb-express.com.

## How it works

1. `direct`: `POST https://superb-express.com/site/search` with the form the tracking page posts: `tracking_code`,
   the number alone. The lookup needs neither the page's session cookie nor a token.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is JSON served as `text/html`: `code` and `list`, keyed by the number asked. Code 200 gives the number
  its origin, its destination and its scans, each a wall clock and a wording, newest first, as a list or an object
  of them. The key must be the number asked.
- A number the tracker holds nothing for gets HTTP 200 with code 100 and 未查询到信息 ("no information found") in
  place of its scans. Only that answer is not found. Another message or code is inconclusive, a redirect or an
  error status is a tracker out of service, HTTP 403 or a verification page is a challenge, and a reply that is
  not the expected JSON is a schema failure.

## Numbers

Its own waybill numbers are S numbers (S单号) of no published length. Parcels are handed to EMS, China Post or
DHL, which carry them under their own numbers, and those numbers stay with those carriers' rules. kuaidi100's page
for the carrier gives one S number as the example to type, which Superb's tracker answers. One number does not
show a layout, so there is no rule.

## Notes

- Scans carry only their wording, which the shared wording rules stage; the newest staged scan leads. China
  Post's rows name the courier and the signer, in brackets too: all are kept, a row is staged without them, as
  for [360 Zebra](../360zebra/README.md), and the courier and the signer are
  result fields.
- Scan times carry no zone and are kept as wall clocks in `local_time`: the scans come from Germany and China.
- The destination is read in English or Chinese; one the library cannot place stays as its name.
- The parcel reply in the tests is synthetic, in the shape the page's script reads.

## Links

The tracking page, `/site/searchview`, looks numbers up from its `tracking_code` parameter, several separated
by commas; the library reads the first.

## Testing

Run `npm run test:carriers:live -- carriers/superb-express`. The history check reads the public sample unless
`SUPERB_EXPRESS_TRACKING_NUMBER` names another number. The not-found check asks for a public China Post sample
unless `SUPERB_EXPRESS_UNKNOWN_NUMBER` names another number.
