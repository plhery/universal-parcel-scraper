# Jiachen International Express

Jiachen International Express (佳辰国际速递), based in Fremont, California, ships parcels from the United
States to China. Its site is jiachenexpress.com.
Its tracking page asks its tenant of Changyunda's FlowLink forwarding system.

## How it works

1. `direct`: one `POST http://flowlinkjiachenexpress.changyunda.cn/APIAdmin/Account/TrackingSelectDomain?CNum={number}`
   with an empty body, as the firm's tracking page on jiachenexpress.com sends it, with no cookie, token or CAPTCHA.
   `jiachenexpress` is the firm's tenant on the system; the tenant's settings name the firm.
2. `retry`: one more request when the first fails to reach the system or hangs. The first gets half of the budget.

The request, the not-found answer (`ErrorCode` `NotExistsCNum` on the number asked), the reply's checks, the rows'
texts and the hand-off to a courier in China are the system's, in [`flowlink.ts`](../jdxexpress/flowlink.ts), which
[JDX Express](../jdxexpress/README.md) also uses.

## Notes

- None of the firm's rows has been seen, so their clock is not known: each keeps its wall clock in `local_time`.
- The reply also carries the recipient's masked name and their address down to the town, which are kept, and the
  last four digits of their phone, which are never read.

## Limitations

- No parcel of this firm has been seen found, and its own wordings have not been seen: rows are staged by the
  shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate, weight, service name or sender.

## Numbers

No public page shows one of its numbers, so there is no rule.

## Links

Tracking links carry the number as `num` on its `select.html` page.

## Testing

Set `JIACHEN_EXPRESS_TRACKING_NUMBER` (and `JIACHEN_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/jiachen-express`.
