# ANE Logistics

Tracks ordinary domestic ANE freight waybills through its official guest API.

## How it works

`direct` posts the whole `billNo` to
`https://www.ane56.com/gw/api/order/v2/searchWayBillByNo`, with the public detail
page as referrer. The site offers Tencent verification, but this guest read needs
no CAPTCHA ticket, account, cookie or bootstrap session.

Both `data[].billno` and `wayBillInfo.ewbNo` must name the whole requested waybill.
Scans keep `operateTime` as a local wall clock. Response construction time is not a scan.
A scan's description is its own text without the staff, phones and hotline it names, cut by the
FlowLink reader's [`flowlinkText`](../jdxexpress/flowlink.ts); a scan without text keeps its
category and code. The stage comes from the scan type (`GOT`, `UNLOAD_IN`, `SENT_SCAN`, `SIGN`…),
some of which are not in capitals. The courier of the round with their phone and who signed are
read from the whole sentences. The day the page expects the freight to arrive (`planArriveTime`)
is the estimate until the delivery. The recipient, addresses and delivery documents are not read.

## Limitations

A list that does not go back to the receipt (`GOT`) is marked partial. PDD (`ecId: 398` /
`scanListPDD`) uses another history contract and remains with enabled providers. Unmapped codes
keep their code without an invented stage, and so does a signature that speaks of a return.
Empty replies stay inconclusive. Shared numeric formats do not establish ownership;
explicit selection or a named handoff is required.

No distinct official Android guest protocol is needed for this web read.

## Testing

`npm run test:carriers:live -- carriers/ane-logistics`
