# iTao Express

iTao Express (爱淘速递), in Pembroke Pines, Florida, is a forwarder whose site is itaoexpress.com. Its tracking page asks its tenant of
Changyunda's FlowLink forwarding system.

## How it works

1. `direct`: one `POST http://flowlinkitaoexpress.changyunda.cn/APIAdmin/Account/TrackingSelectDomain?CNum={number}`
   with an empty body, as the firm's tracking page on itaoexpress.com sends it, with no cookie, token or CAPTCHA.
   `itaoexpress` is the firm's tenant on the system; the tenant's settings name the firm.
2. `retry`: one more request when the first fails to reach the system or hangs. The first gets half of the budget.

The request, the not-found answer (`ErrorCode` `NotExistsCNum` on the number asked), the reply's checks, the rows'
texts and the hand-off to a courier in China are the system's, in [`flowlink.ts`](../jdxexpress/flowlink.ts), which
[JDX Express](../jdxexpress/README.md) also uses.

## Notes

- The firm writes its own rows, from Miami to customs in China, without a code: [`statuses.json`](statuses.json) maps
  their texts. Nothing in them says whether the clock is Miami's or China's, so each keeps its wall clock in
  `local_time`.
- Its last row says 顺丰已揽收, "your parcel is out for delivery", and in the same breath that customs may still be
  sampling the parcel: it is the hand-off to SF Express and stays `in_transit`. SF's number is in
  `delivery_tracking_number`; its own scans are asked of SF.
- The reply also carries the recipient's masked name and their address down to the town, which are kept, and the
  last four digits of their phone, which are never read.

## Limitations

- The system adds the courier's scans in China only while its own source has them; the delivery is SF's to tell.
- No delivery estimate, weight, service name or sender.

## Numbers

A waybill is seven digits, which many firms' numbers are, so there is no rule and detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 6 to
30 letters and digits.

## Links

The tracking page opens the number from its `num` parameter.

## Testing

Set `ITAO_EXPRESS_TRACKING_NUMBER` (and `ITAO_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/itao-express`.
