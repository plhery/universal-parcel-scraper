# ZTO Express

Chinese domestic ZTO waybills use the [official tracker](https://www.zto.com/check).
Number shapes overlap other carriers; only a matching response confirms ownership.
ZTO International uses a separate network and tracker.
Its waybills, 771 and eleven digits, are tracked as [ZTO International](../zto-international/README.md).

The tracker posts to `hdgateway.zto.com/batchGetTrace`, which asks every caller for
Dingxiang's verification code (`10201`) before it answers, from home and server networks
alike and for the page's own first request too. So with the bundled TRAWL image configured
a lookup starts in the browser; without one the plain post still runs and its challenge
goes to enabled universal providers. The page obtains a Dingxiang challenge
from `mapi.zto.com/captcha/image2`, solves a slider and, when requested, clicks
Chinese characters in order using local OCR. It asks for another puzzle when it cannot
read one, at most twice, and once after a refused answer, since Dingxiang shows the
same picture again after a refusal. A second refused answer ends the lookup: Dingxiang
then takes none from that browser. The page submits its own verification
token and repeats tracking in the same context. Tokens stay inside that context.

Verification can fail or exceed the lookup budget. The challenge reason says where it
stopped, from the [shared set](../../ARCHITECTURE.md), and the service's `zto.verification`
warning has each puzzle's detail. Enabled universal providers
remain available for those failures and for fuller history: the public PC tracker
suppresses earlier traces even after verification. The adapter marks its history
as incomplete and keeps the carrier's epoch scan clocks. A trace's label in Chinese shows
the English of its type, and takes over the row stored in Chinese. A reader of Chinese gets
ZTO's own label instead, which takes over the row stored in English. Every move has one type and label,
`运输中`, so its sentence says which it is: an arrival (`快件已到达 …`) or a departure for the next site
(`快件已发往 …`), told as one and taking over the row stored as in transit. A trace's sentence
(`traceDescText`) names the courier with a mobile (`courier_name`, `courier_phone`), who signed (`signed_by`)
and the station or locker where the parcel waits (`pickup_point`); it is kept beside the label as `original_description`.
The signer and the station end once the parcel moves on or goes out again.
A signature whose sentence says that a transit warehouse puts a new waybill on the parcel and sends it
on ("将由中转仓换单发往目的地") is in transit under that wording: ZTO's part is over, the parcel's trip is not.
A warehouse that signs without that clause is the parcel's address, and the parcel is delivered there.
A parcel sent back (`已退回`) is on its way to the sender from there, and signed for at the branch that
took it in it is returned; a round, a wait or a signature at another branch is the recipient's again.
The reply names no country. ZTO's express services cover mainland China alone, which is the destination except on a
return or once a transit warehouse sends the parcel on ([homeDestination.ts](../../places/homeDestination.ts)).
A parcel from abroad opens with its forwarder's rows, which have a time and a sentence but no type,
label or site: the sentence is the scan, at the country its brackets open with.

For hours at a time Dingxiang refuses every right answer a browser that shows Linux gives, and takes
those of one that shows Windows or macOS on the same server and address. So the lookup runs in a browser
of that kind ([desktop-camoufox.mjs](../../trawl/desktop-camoufox.mjs)). The refusals start after many
lookups close together, so the catalog asks for a parcel at most every hour, every half hour while it is
out for delivery, and two hours after a failure.

HTTP recognition does not ask ZTO: its gateway challenges a server's probes, and most
twelve-digit numbers it would be asked about belong to FedEx, which issues the same shape.
Browser recognition asks it about fourteen-digit waybills beginning with 73, the series
of its archived waybill links, or 79, a series its tracker answers with domestic scans
too. It runs the page's verification alone, which fits the browser probe's budget. A
matching reply confirms the number; GLS Netherlands prints some fourteen-digit runs
beginning with 73 too, and Hermes Austria some beginning with 79. Every fourteen-digit number
beginning with 73 or 79 that the app tracked was ZTO's, none DPD's, so `zto-3` lists ZTO
first among the suggestions for them and keeps the other networks as candidates.

The legacy image endpoint does not supply the page's plain-code challenge. Mobile
H5 tracking requires a signed-in ZTO account. The
[Android app](https://www.zto.com/) (`cn.beekee.zhongtong`) also gates its native
waybill-detail screen on saved login state. Its `getBill` history, order details
and phone verification belong to that account flow; they are separate from the
public PC tracker. The unauthenticated ZTO International route does not establish
domestic shipment ownership, and Cainiao's global tracker answers a domestic ZTO waybill
without its detail.

Forwarders that hand parcels to ZTO, such as [ESOWAY](../esoway/README.md) and
[Global Express](../globalexp/README.md), copy ZTO's
sentences into their own trackers, with the courier's name and mobile, the branch's
phones and the pickup point. [`relayed.ts`](relayed.ts) reads such a sentence: `shownZtoText`
gives it with all of them, who signed and the pickup point apart, without ZTO's help line and
thanks; `relayedZtoText` gives the bare step without them. Both give the city its brackets open
with as the place.

## Testing

Set `ZTO_TRACKING_NUMBER` and `FLARESOLVERR_URL` privately, then run
`npm run test:carriers:live -- carriers/zto`.
