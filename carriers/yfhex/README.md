# YFHEX

YFHEX is 原飞航物流 (深圳市原飞航物流有限公司, Shenzhen Yuanfeihang Logistics), a Shenzhen
cross-border forwarder whose site is yfhex.com. Universal providers name it YFH. It collects parcels at its
stations in Guangdong, hands international ones to FedEx or its own lines, runs a Taiwan line and carries some
domestic freight through a Chinese courier.

## Numbers

Its express waybills are ten or twelve bare digits on the public samples, a shape many carriers share, so there is
no detection rule. Parcels reach the adapter through the carrier being chosen or a universal provider's carrier
name. Providers name YFH for `HRBC` and ten digits too, but YFH's tracker did not know such a parcel and Cainiao's
answered it, so detection suggests AliExpress for them.

## Retrieval

1. `direct`: `GET https://api.yfhex.com:8443/getTracking?firstbillid={number}`, the home page's express lookup,
   with no cookie, token or check.
2. `retry`: the same request once more after a network failure.

The answer is a JSON list served as `text/html`: the waybill's rows, or an empty list. The empty list is
inconclusive (`express_not_found`), not a missing parcel: the lookup lists only express waybills, and the small-parcel
and line numbers live on the other tracker below. Rows for another number are inconclusive too.

The home page sends small-parcel and line numbers to `toms.yfhex.com:6055/track_query_c.aspx` and import parcels
to the same page on port 6010 over HTTP. That page shows a new visitor a slider picture check, and the server
refuses the lookup until the check is solved. The check's picture reply states the piece's offset, which the
check accepts back; the page then answers a number it does not know with `暂无记录`. The adapter does not ask it.

## Clocks

FedEx's rows and the line system's end with the offset of their clock, `(Timezone:+09:00)` or `(Timezone:-6)`,
and keep it, wherever the row was. YFHEX's network rows and the couriers' rows it relays state none and are read on
China's clock. The list is ordered by wall clocks across offsets, so the adapter orders it by instants: FedEx's
label, stated on US Central time, falls after the station's scans in China that the list puts below it.

## Privacy and wording

Its network rows name scanners and collectors, and the domestic courier's rows name the courier with a phone, the
signatory, a hotline and an app. The adapter keeps each row's place and sentence without those names, the transfer
number, and the clauses that give a phone, a hotline, a note, advice or thanks. A row's place drops the postcode
FedEx adds. When `AgentName` is FedEx, `SecondBillID` is read as FedEx's number for the delivery; a line partner
named only as other is not.

The scans are staged by `statuses.json`, matched by the first code a sentence holds; other sentences by the shared
wording rules.

## Links

The port 6055 tracker writes the number in `?track_number=` into its query box.

## Testing

`npm run test:carriers:live -- carriers/yfhex` reads the first confirmed public sample, or `YFHEX_TRACKING_NUMBER`
when set, and a made-up number, or `YFHEX_UNKNOWN_NUMBER`, as inconclusive.
