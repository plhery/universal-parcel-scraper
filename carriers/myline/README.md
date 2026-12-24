# Myline

Myline is a Zhejiang operator of international express lines. Its site, myline56.com, is a tracking
page for up to 30 numbers at a time, which asks an open service of its transport management system.

## How it works

1. `direct`: one `POST https://www.myline56.com/tms-saas-web-wechat-app/queryTraceToWebList` with the
   form `head={}&body={"noList":"{number}"}`, as the tracking page sends it, with no cookie, token or
   CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half
   of the budget.

## Notes

- The reply's `body` is the JSON text of a list with an entry per number. The page takes the entry
  whose waybill number or delivery number is the number asked; so does the adapter, and an entry for
  another number is inconclusive.
- A number the firm does not hold gets an entry that only echoes it, without rows. The page shows
  that, and an entry without rows, as a number it cannot find, so a bare echo is inconclusive with
  the reason `portal_not_found`, never not found: tracking leaves the number to other sources, and
  recognition counts it as unknown. An entry that carries a delivery number or rows, but no row to
  show, is held without history.
- Rows give no zone and are written in several countries: each keeps its wall clock in
  `local_time`. The page draws no status; the shared wording rules stage the rows.
- Beside the number asked the page shows the entry's `refno` as a tracking number (追踪编号), without
  saying whose it is, so it only finds the entry and is not given as a delivery number.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The
  live check covers the route and its answer for an unknown number.
- No delivery estimate, weight or delivery carrier.

## Numbers

No public page shows a Myline number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5
to 40 letters, digits and hyphens.

## Links

The tracking page takes numbers typed into its form and reads none from its address, so there are no
tracking links.

## Testing

Set `MYLINE_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/myline`. The check of the answer for an unknown number asks
an invented number, or `MYLINE_UNKNOWN_NUMBER` when set.
