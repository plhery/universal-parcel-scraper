# Dekun Logistics

Tracks Dekun Logistics (德坤物流), a Shenzhen less-than-truckload network for heavy freight that
runs its lines with partner line-haul carriers, through the waybill lookup on its own site.

## How it works

The site's search opens `https://www.dekuncn.com/goodsnew-num_<waybill>.html`, whose script posts
an empty body to `https://www.dekuncn.com/goodsnew_detail_cx-num_<waybill>.html` with
`X-Requested-With: XMLHttpRequest`. `direct` sends the same request with no session, token or
captcha. A request that fails to reach the server gets one `retry` in the rest of the budget. The
reply is JSON the server labels text/html: `status` 1 with the waybill's rows newest first, or
exactly `{"status":0,"result":[]}` for a waybill it does not hold. Any other answer without rows is
inconclusive.

Every row must be the whole waybill asked. A row's operation type, such as 到货确认, is its code,
and its city the location, or its branch when it names no city. Rows give China's wall clock and,
in `centem`, the same minute in epoch seconds; the adapter returns the instant after checking that
the two agree. The wording is the row's text without the signer, the closing notice and the
branches' phone numbers. The signer a delivery's row names and the town the freight goes to are read:
本人 says that the recipient took it in person, while a stock word such as 收货人 and a destination
that is a branch are left out. The staff who scanned, the goods and their packing are never read.

## Truck positions

Besides Dekun's own rows, a history holds positions of a line-haul truck: one every four hours from
a GPS feed (`ZHONG_JIAO`) and some typed in by staff (`MANUAL`). The adapter keeps a position only
while Dekun's newest own row before it is a departure (短驳出库, 分单配载 or 终端中转), and only
where the town changes. A truck parked overnight pings the same town several times, and the feed
goes on after the freight has reached a branch: in the public sample, positions on the road from
Henan follow the freight's arrival in Lanzhou, hours after its truck got there. The positions kept
are in transit and show the towns the freight passed between branches.

## Network

The site sits behind Alibaba's edge, which answers HTTP 403 to addresses outside mainland China,
so a deployment outside mainland China needs an exit there. The adapter reads that refusal as a
challenge, never as a missing waybill.

## Limitations

A waybill is ten digits, alone or after `DK`. Rule `dekun-logistics-1` claims the second, which no
other network is known to print; ten digits alone are a shape other carriers share, so they need
explicit selection. The waybill page opens with an empty search box, so there is no
tracking link.

## Testing

`DEKUN_LOGISTICS_TRACKING_NUMBER=… DEKUN_LOGISTICS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/dekun-logistics`
