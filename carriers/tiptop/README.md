# TipTop

TipTop parcels use enabled universal providers. There is no dedicated adapter.

TipTop is the trading name of 义乌壹皓国际物流有限公司, a Yiwu company running cross-border
small-parcel lines, overseas warehouses and freight forwarding. Its site is tiptop56.com, whose
footer says TipTop Express has suspended service and that the site is not a courier company.
Parcels with its numbers still move, and 17TRACK's TipTop service still answers them.

## Numbers

Its tracking numbers read `YHC`, twelve digits and `CN`, as the example on a tracker's TipTop page
shows. The prefix spells Yihao, the company's name, and 17TRACK's TipTop service answers numbers of
this shape with their history from Yiwu to the destination country, so the rule is high
confidence. 17TRACK's TipTop service also answers a number of `YH`, twelve digits and `CN`; two
letters are a short prefix, and 17TRACK lists another Chinese forwarder as YH,
[Yihong Technology](../yihong-technology/README.md), whose numbers no public page shows, so that
rule is low confidence and only suggests TipTop. The enabled universal providers answer.

## Why there is no adapter

Its site is built on ChinaParcels' site template, and the tracking box posts the number to
`chinaparcels.com/track-trace`, ChinaParcels' universal tracker behind a Cloudflare check, rather
than to a tracker of TipTop's own. ChinaParcels names no courier for a `YHC` number and lists no
TipTop service to choose. No other public tracking surface names TipTop.

## Links

No address on its site opens one parcel.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
