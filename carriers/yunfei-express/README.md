# Yunfei Express

Yunfei Express (云飞速运), in South El Monte, California, is a forwarder whose site is yunfeiexpress.com. Its tracking page asks its tenant of
Changyunda's FlowLink forwarding system.

## How it works

1. `direct`: one `POST http://flowlinkyunfeiexpress.changyunda.cn/APIAdmin/Account/TrackingSelectDomain?CNum={number}`
   with an empty body, as the firm's tracking page on yunfeiexpress.com sends it, with no cookie, token or CAPTCHA.
   `yunfeiexpress` is the firm's tenant on the system; the tenant's settings name the firm.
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

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 6 to 30
letters and digits.

## Links

The tracking page opens the number from its `num` parameter. The site is served over plain HTTP only.

## Testing

Set `YUNFEI_EXPRESS_TRACKING_NUMBER` (and `YUNFEI_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/yunfei-express`.
