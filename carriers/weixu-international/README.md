# Weixu International Logistics

Tracks waybills of Weixu International Logistics (威旭国际物流), a forwarder in Henan with branches in
Xuchang and Zhengzhou. Its site is wexugjwl.com.

## How it works

The tracking page on wexugjwl.com asks Weixu's own tenant of the T6 platform (T6国际物流专线管理系统)
at `120.55.41.78:8180`, over plain HTTP only. The requests, checks and rows are the platform's, in
[Eudore's `t6.ts`](../eudore/t6.ts), with this tenant's origin:

1. `direct`: `POST /trackList` searches the number in the platform's number fields, then
   `POST /trackItem` asks for the timeline of the waybill found. A number the tenant holds nothing
   under is `{"code":0,"data":[],"count":0}`, which is not found.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, cookie, CAPTCHA or browser is needed.

## Notes

- The line's own wordings are English scan names, from pickup in Xuchang to the delivering
  partner's scans abroad. The status map holds none: the shared wording rules stage the rows they
  read, and the rest keep no stage.
- Rows keep their wall clocks and are dated on their place's clock. A row naming only a country
  keeps its wall clock alone. The search's postcode is `receiver_address`; the references and
  the delivering partner's number of the search stay out of the result.

## Limitations

- No delivery estimate or weight, and no delivery carrier.
- The tracker has no HTTPS, so the number crosses the network in clear text, and the weekly probe
  has no canary page for the carrier.

## Numbers

The tracking page checks for `1ST` and digits and gives a waybill of `1ST` and eleven digits as
its example, which the tracker answers. FIRST LINE's high rule claims that layout and its tracker
does not know the example, so detection names FIRST LINE: Weixu's waybills reach this adapter by
an explicit carrier or a universal provider's carrier name.

## Links

The tracker's `/track` page with the number as `waybillnumber` fills its search field with it.

## Testing

Set `WEIXU_INTERNATIONAL_TRACKING_NUMBER` (and `WEIXU_INTERNATIONAL_UNKNOWN_NUMBER` for the
not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/weixu-international`.
