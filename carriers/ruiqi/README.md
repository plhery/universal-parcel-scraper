# Ruiqi Logistics

Ruiqi Logistics (锐骑物流, 深圳市锐骑物流有限公司) is a Shenzhen cross-border operator of small-parcel
lines to the United Kingdom, Germany and the United States, which flies parcels out, clears them and
hands them to postal and express carriers there. Its site, ruiqiexpress.com, tracks parcels in a bar
on its home page, through a JSON relay of its Hualei (华磊) tracking page.

## How it works

1. `direct`: one `GET https://trackapi.ruiqiexpress.com/api/hualei/track?documentCode={number}`, as the
   site's tracking bar sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the relay or hangs. The first gets half of
   the budget.

## Notes

- The relay gives each block of the Hualei page as a waybill: its columns and its rows. For a number it
  holds nothing for, the page shows one block that only echoes the number as its reference, without
  the tracking number column. The relay answers that with `Found` false, no waybill and the message
  未查询到该单号的轨迹信息 (no tracking found for this number); it used to pass the block on, with the
  status's "/" in the local-time field. Only those two answers are not found. An order the page holds
  shows its tracking number, and its rows. Another empty answer, a reply that is not a success or one
  for another number is inconclusive.
- A waybill answers the number when its reference or tracking number is the number. Once the delivery
  carrier's number takes the tracking number column, the page still finds the order by Ruiqi's own
  number without showing it: a lone waybill with rows then answers a number of Ruiqi's own shape.
- Rows give no zone, and a partner abroad writes them on its own clock: each keeps its wall clock in
  `local_time`. Hualei tenants write whole timelines ahead, so a row dated after the lookup on
  Beijing's clock, the platform's, is held back as written ahead.
- Rows are staged by the shared wording rules. The page's badge comes from the status column by
  keyword rules of its own; the adapter does not read that column.
- Rows are cleaned as the shared [Hualei](../gzyl/hualei.ts) reader cleans them: no markup, and no
  place repeated at the head of the wording. A row keeps the postcode and the signatory it names, is
  staged without them, and gives the signatory as `signed_by`.
- The relay's host still sends a certificate that has expired, which Node refuses. The adapter trusts it by its
  fingerprint, for this host only, through
  [trustingExpiredCertificate](../../core/transport/expiredCertificate.ts). A renewed one verifies as usual;
  another expired one fails as a transport error until its fingerprint replaces the one in
  [adapter.ts](adapter.ts).
- The destination, the shipper's reference, the delivery carrier's number and the recipient the reply
  carries are not read.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the tracking bar's script
  draws. The live check covers the route and its not-found answer.
- The relay reads the page's columns by position, so the delivery carrier's number and destination are
  not trusted, the recipient is not read and no delivery carrier is named. No delivery estimate or weight.

## Numbers

The site's tracking script checks its own numbers against `RQ`, a channel code (`US`, `GB`, `DE`,
`Y2`, `VK` or `AC`) and twelve digits. That layout is the company's own, so the rule names Ruiqi
with high confidence. No public page shows a whole number; the corpus holds a made-up one. The
adapter also takes a reference or delivery carrier's number of 6 to 40 letters, digits and dashes.

## Links

The tracking bar takes the number only in its form, so the catalog sends people to the site.

## Testing

Set `RUIQI_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/ruiqi`. The not-found check asks the made-up number, or
`RUIQI_UNKNOWN_NUMBER` when set.
