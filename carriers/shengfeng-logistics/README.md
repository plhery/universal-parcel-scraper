# Shengfeng Logistics

Tracks Shengfeng Logistics (盛丰物流), a Fujian freight group running line haul, warehousing and
delivery across China, through the order search on its own site.

## How it works

The order query on `https://www.sfwl.com.cn/` frames `https://w3o-csp.sfwl.net/Search`, whose script
asks `https://w3o-csp.sfwl.net/Search/GetTrackInfo?r=<random>&sn=<waybill>&phone=` with the waybill
URL-encoded twice and no phone. `direct` sends the same request with no session, captcha or phone.
A request that fails to reach the server gets one `retry` in the rest of the budget.

The reply's `data` is a JSON string of the waybills under the number, each with its traces. Only
the waybill whose `sheetNo` is the whole number asked is read. A trace's status, such as 在途, is
its code, its city the location, and its remark the wording, without the signer and the inquiry
phone. The rows the page itself hides, 下线跟踪 and GPS, and those whose clock is unset
(`0001-01-01 00:00:00`) are left out. Clocks are China's wall clock, kept as local times. The
waybill's signer is kept once it is delivered, and its destination town. The recipient's mobile, the
staff who traced each row, the goods and their weight, which has no unit, are never read.

The tracker searches the last six months only. A number it does not hold there gets the notice
仅支持近6个月的运单查询。, read as not found; any other notice is inconclusive. Kuaidi100's sample
waybill gets an empty list instead, which says neither that the tracker holds the waybill nor that
it does not, so the adapter reports no history without a reason.

## Network

The tracker's host answers only mainland Chinese addresses: from elsewhere its connections time
out, while `www.sfwl.com.cn` answers. A deployment outside mainland China needs an exit there.

## Limitations

The public samples are eight digits, a shape other carriers share, so the carrier is never detected
and needs explicit selection. A link's `orderSn` only fills the search box, without searching, so
there is no tracking link.

## Testing

`SHENGFENG_LOGISTICS_TRACKING_NUMBER=… SHENGFENG_LOGISTICS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/shengfeng-logistics`
