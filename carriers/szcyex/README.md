# Chengyun International

Chengyun International (成运国际, 成运国际物流供应链（深圳）有限公司) is a Shenzhen cross-border forwarder. Its site is
szcyex.com, whose tracking link opens its customer portal's tracking page, `user.szcyex.com/trackInfo`.

## How it works

1. `direct`: one `GET https://user.szcyex.com/user/api/open/getTrackInfo?number={number}`, the portal's open lookup the
   tracking page asks, with no cookie or token. It takes a waybill, forwarding or FBA number.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- An entry of type 0 with no row, whose message says the number is unknown (未查询到该单号信息), is the answer for a
  number the portal holds nothing under. Any code but 200 is an unfinished lookup.
- The reply lists an entry per number, naming the number asked and its forwarding number; only the entry of the number
  asked, as either, is read, and a reply without it is refused.
- Rows are read as the page reads them: newest first, each with its wall clock and text. The entry's channel is read
  as the service, its country as the destination, and its forwarding number as the last-mile number when it differs
  from the one asked. An entry with no row yet is listed without a history.

## Limitations

- No Chengyun International parcel has been seen found under a public number: the found reply is read as the tracking
  page reads it, and rows are staged by the shared wording rules. The live check covers the route and its not-found
  answer.
- No place, delivery estimate or weight. The page takes the number from a form, so the catalog has no tracking link.

## Numbers

No public page shows a Chengyun International number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters,
digits and hyphens.

## Testing

Set `SZCYEX_TRACKING_NUMBER` (and `SZCYEX_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/szcyex`.
