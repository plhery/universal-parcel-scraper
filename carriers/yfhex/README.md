# YFHEX

YFHEX is 原飞航物流 (深圳市原飞航物流有限公司, Shenzhen Yuanfeihang Logistics), a Shenzhen
cross-border forwarder whose site is yfhex.com. Universal providers name it YFH or YFH Express. It collects parcels at its
stations in Guangdong, hands international ones to FedEx or its own lines, runs a Taiwan line and carries some
domestic freight through a Chinese courier.

## Numbers

Its express waybills are ten or twelve bare digits on the public samples, a shape many carriers share, so there is
no detection rule. Parcels reach the adapter through the carrier being chosen or a universal provider's carrier
name. Providers name YFH for `HRMJ` and ten digits, but neither of YFHEX's trackers knew such a parcel, so there is
no rule for them. Providers name YFH for `HRBC` and ten digits too, but YFH's tracker did not know such a parcel and
Cainiao's answered it, so detection suggests AliExpress for them.

## Retrieval

1. `direct`: `GET https://api.yfhex.com:8443/getTracking?firstbillid={number}`, the home page's express lookup,
   with no cookie, token or check.
2. `retry`: the same request once more after a network failure.

The answer is a JSON list served as `text/html`: the waybill's rows, or an empty list. The empty list is
inconclusive, not a missing parcel: the home page sends small-parcel numbers to another tracker, below. It is
still the lookup's answer about the number (`portal_not_found`), not an outage. Rows for another number are
inconclusive too.

The home page sends small-parcel and line numbers to `https://toms.yfhex.com:6055/track_query_c.aspx` and import
parcels to the same page on port 6010 over plain HTTP. The page needs no account: it opens an ASP.NET session, and a
lookup posts its form back after a slider picture check. `Captcha/CaptchaHandler.ashx?action=GetCaptchaImage`
states the piece's offset (`OffSetX`) and `action=ValidateCaptcha` takes it back as `offsetx`; until then the form
answers `验证码错误,请重试`. Once the check is passed it answers `暂无记录` even for the line waybills the express
lookup answers, and no number it knows has been found, so that answer proves nothing and the adapter does not ask
it. The same host's `webservice/Service.ashx` (`method=track`, the rtb56 platform's lookup) needs no check, but it
relays the express lookup's rows unchanged, without their places, so it adds nothing either.

## Clocks

FedEx's rows and the line system's end with the offset of their clock, `(Timezone:+09:00)` or `(Timezone:-6)`,
and keep it, wherever the row was. YFHEX's network rows and the couriers' rows it relays state none and are read on
China's clock. The list is ordered by wall clocks across offsets, so the adapter orders it by instants: FedEx's
label, stated on US Central time, falls after the station's scans in China that the list puts below it.

## Wording

Its network rows name scanners and collectors, and the domestic courier's rows name the courier with a phone, who
took the parcel, a hotline and an app. The adapter keeps each row's place and sentence without the scanners and
collectors, the transfer number, an empty note and the clauses that advertise the app or thank the reader. Who took
the parcel is also `signed_by`. The postcode FedEx adds to a place is a part of its own. `SecondBillID` is the number
for the delivery: FedEx's when `AgentName` names FedEx, and given without a carrier for a line partner named only as
other.

The scans are staged by `statuses.json`, matched by the first code a sentence holds without the people it names; other sentences by the shared
wording rules.

The courier on the round is `courier_name`, with the mobile beside the name as `courier_phone`; the hotline and the
branch's line aren't.

## Links

The port 6055 tracker writes the number in `?track_number=` into its query box.

## Testing

`npm run test:carriers:live -- carriers/yfhex` reads the first confirmed public sample, or `YFHEX_TRACKING_NUMBER`
when set, and a made-up number, or `YFHEX_UNKNOWN_NUMBER`, as inconclusive.
