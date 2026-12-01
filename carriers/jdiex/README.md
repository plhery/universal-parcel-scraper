# JDIEX

JDIEX (JDI国际物流), based in Rosemead, California, ships parcels from the United States to China. Its site is
jdiex.com.
Its tracking page asks its tenant of Changyunda's FlowLink forwarding system.

## How it works

1. `direct`: one `POST http://flowlinkjdiex.changyunda.cn/APIAdmin/Account/TrackingSelectDomain?CNum={number}`
   with an empty body, as the firm's tracking page on jdiex.com sends it, with no cookie, token or CAPTCHA.
   `jdiex` is the firm's tenant on the system; the tenant's settings name the firm.
2. `retry`: one more request when the first fails to reach the system or hangs. The first gets half of the budget.

The request, the not-found answer (`ErrorCode` `NotExistsCNum` on the number asked), the reply's checks, the rows'
texts and the hand-off to a courier in China are the system's, in [`flowlink.ts`](../jdxexpress/flowlink.ts), which
[JDX Express](../jdxexpress/README.md) also uses.

## Notes

- None of the firm's rows has been seen, so their clock is not known: each keeps its wall clock in `local_time`.
- The reply also carries the recipient's masked name and address and the last four digits of their phone. They
  are never read.

## Limitations

- No parcel of this firm has been seen found, and its own wordings have not been seen: rows are staged by the
  shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate, weight, service name, sender or recipient.

## Numbers

No public page shows one of its numbers, so there is no rule.

## Links

Tracking links carry the number as `num` on its `select.html` page when `type` is `cnum`; the same page
also looks up a phone number.

## Testing

Set `JDIEX_TRACKING_NUMBER` (and `JDIEX_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/jdiex`.
