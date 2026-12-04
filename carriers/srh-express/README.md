# SRH Express

SRH Express (赛瑞达物流) is a Shenzhen forwarder of international express lines, whose site is srh-express.com. Its
waybills carry its own SR number and, once handed over, the delivering partner's transfer number.

## How it works

1. `direct`: one `GET https://www.srh-express.com/index/index/search?express_no=<number>`, the page the site's
   tracking box opens. The server renders the results: the number back in the text box, then one block per waybill
   found, with the waybill's own number and its state in brackets, its transfer number and its scan rows.
2. `retry`: the same read once more after a request fails to reach the site or hangs.

No account, key, cookie, CAPTCHA or browser is needed. The page answers a waybill's own number and its transfer
number alike.

- The text box must hold the number asked, and the waybill read must carry it as its own or its transfer number.
- A results section with no waybill block is the site's answer for a number it does not hold, which is not found.
  A page without the results section, a browser check or any status but 200 is never read as not found.

## Notes

- The site answers HTTP 500 to `Accept-Language: *`, the runtime's default, so the request names Chinese.
- The page shows only some scans: a waybill whose state reads 已签收 can list its warehouse receipt alone. The state
  beside the number therefore gives the stage, by [`statuses.json`](statuses.json), and the last status text.
- Rows start with the place in brackets (【深圳】); the place is kept apart from the text.
- Rows give a wall clock with no zone, so each keeps it as `local_time` with no instant.
- The result gives the SR number as the canonical number and a different transfer number as the delivery number.
  The page does not name the delivering partner.
- The page can link proof-of-delivery pictures; they are not read.

## Limitations

- No delivery estimate, weight, service or delivering partner's name.

## Numbers

The search page's tip, left in its source, gives an SR number and two transfer numbers as examples. SR and nine
digits is a short generic shape and the transfer numbers are partners' bare digits, so there is no rule: parcels reach
the carrier by an explicit carrier or a universal provider's carrier name. The SR sample is in
[`numbers.json`](numbers.json); a transfer number is the partner's, so it serves only as a fixture.

## Testing

`npm run test:carriers:live -- carriers/srh-express` tracks the public sample, or the number in
`SRH_EXPRESS_TRACKING_NUMBER`, and checks an invented number, or `SRH_EXPRESS_UNKNOWN_NUMBER`, reads as not found.
