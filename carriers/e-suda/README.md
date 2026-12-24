# E-Suda International Logistics

E-Suda (深圳市俄速达国际物流有限公司, E-Suda (ShenZhen) International Logistics) is a Shenzhen forwarder of
Russia lines by air, sea and road; 17TRACK lists it as ESD. The tracking box on its site, szesd56.com, opens the
tracking page of the 跨境V6 system at v6.hstsz.com for `companyId=80100`, which the adapter reads. The platform names
that company 环世通国际物流, not E-Suda: E-Suda's site sends its customers to that company's tracker, which answers for
all of the company's waybills, so other forwarders' sites can link the same page.

## How it works

1. `direct`: one `POST https://v6.hstsz.com/ord/order/guest/pod` with
   `{"company":80100,"language":"zh-CN","trackNoList":["<number>"]}`, the request the tracking page sends. No
   cookie, token, CAPTCHA or account is needed: the page's signing headers are not checked. The reply is JSON,
   `{code, msg, data}`, with one entry per number asked.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget,
   so the retry fits in the rest.

- The entry must name the whole number asked in `trackNo`; a reply without it is indeterminate.
- An entry with only `msg` 暂无轨迹更新或错误单号 ("no tracking update yet, or a wrong number") is the page's
  answer for a number it shows nothing under, which the adapter reads as not found: the tracker gives the same
  answer for an order not yet scanned. Any other `msg` is a refusal.
- Row times are epoch milliseconds, which the page shows in the viewer's zone, so they are instants.
- Rows with a planned time (codes worded 预计…, "expected") are left out: they are no scan and may lie ahead.
- The company's status list (`/ord/pod/status/guest/list?company=80100`) names its row codes; they give the
  stages, and the order's latest code gives the parcel's. Rows with other codes are staged by the shared wording
  rules. `podStatName` is the row's place.

## Limitations

- No E-Suda order has been seen found: the found reply is read in the layout the page's script reads.
- The order's destination, which the page shows by its name, is read by its country code.
- The line name and proof-of-delivery files the page shows are not read.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter
answers any number of 5 to 40 letters and digits with a digit.

## Links

The tracking page reads the company from `companyId` and the numbers from `nos`, separated by commas, in its address
fragment, and looks them up on load. A link naming more than one number is not read.

## Testing

Set `E_SUDA_TRACKING_NUMBER` (and `E_SUDA_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/e-suda`.
