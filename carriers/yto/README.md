# YTO Express

Tracks Chinese domestic waybills, and YTO Global waybills (YTG and twelve digits) once YTO's
overseas centres scan them, through the official website's consumer feed.

## How it works

1. `direct`: one anonymous JSON POST to www.ytoexpress.com returns an identity-bound scan
   list. The website displays a slider before querying; the feed accepts reads without
   cookies or a challenge token. The adapter uses each scan's operation code and preserves
   the feed's newest-first order.
2. `retry`: a read that fails to reach the site, or hangs, runs once more within the
   budget, on www.yto.net.cn, the website's own domain for the same feed. The first read
   gets half of the budget, and at least three seconds, which the feed takes from abroad:
   recognition's short budget halved would time out before it answers. An HTTP status or
   a reply is never sent again.

www.yto.net.cn resolves to a CDN edge that changes every minute, and some edges take no
connection from abroad, so a read on that name can hang until its timeout.
www.ytoexpress.com, under YTO's own certificate, serves the same feed from YTO's addresses,
so it is read first.

## Notes

Domestic scan clocks use China time. Invalid dates remain unresolved. Return dispatch
keeps subsequent movement, collection and signature scans on the return to the sender.
The way back is an exception until the sender signs.
A scan shows its short operation label and depot. The website's expanded description is kept
whole beside it, without YTO's hotline, as `original_description`; it names the courier who
collected or delivers the parcel with their phone, who signed (`signed_by`) and the station or
locker where the parcel waits (`pickup_point`), with its address when the waiting scan gives one:
the delivery's own scan names the point again without it. Both end once the parcel moves on. A round's label is followed by its courier:
"Out for delivery (<name>, <phone>)", who is also `courier_name` and `courier_phone`. A round can open with its site and courier
("【<site>】的<name>（<phone>）正在为您派件") and then say what YTO's couriers' own numbers
("专属号码") look like: that is no name.
The locker and station code (`751`) also marks a warehouse checking in a parcel addressed to it
("仓库正在验收中"): nobody has to collect that parcel, so it stays in transit until it is signed for.
A forwarder's warehouse done with that check-in signs under the code of a delivery (`745`), and only
the description says that it puts a new waybill on the parcel and sends it on ("将由集运仓换单发往目的地").
That scan is in transit too, under its own wording: YTO's part is over, the parcel's trip is not.
A marketplace's transit warehouse ("中转仓") does the same under both codes, and its sentence at the locker and
station code already names the new waybill: nobody has to collect that parcel either.
A parcel taken back out of a station is in transit, unless the description says that the station brings it to
the door ("站点已安排…送货上门"): that is the delivery round.
The feed can send a scan with its code and description but no label or depot. Such a scan
takes the label the website gives its code. An arrival, a departure, a pickup or a round without
a depot takes the first place its description names, unless that bracket gives a contact. City information (`123`),
"快件途径<city>", is the parcel passing through a city between centres: it reads as in
transit, with that city as its place. A code without a label
of its own stays malformed.
Known labels are shown in English, and rows stored with the Chinese label take the
English in place. A reader of Chinese gets YTO's own Chinese label instead, and a scan read
in either language keeps its row. The scans of a return that read as a delivery or a round
keep the English that says the parcel is going or went back to its sender.

An overseas centre's scan on a YTO Global waybill has a code of words, such as `DEBUS` or
`SIGN_01`, its delivery, no label, and a description that names the centre before the label
("<centre>,已收入"). The
scan takes that label and the centre as its place. A code of words the adapter does not
know keeps no stage; without that form, its description's clauses before a contact, or the
whole of one that opens with a contact, are its label. Its clock is China time: Cainiao's copy of the same scan, with its stated offset,
gives the same instant to the second.

Relayed Chinese labels and their translations use the same vocabulary as direct scans. 17TRACK
relays the expanded description instead; its copy is read without YTO's hotline.

## Limitations

The feed gives a visitor who is not logged in the two newest scans; the website shows the
rest after a login, which the adapter does not have. An answer of two scans is therefore
marked `history_truncated`, so the fallbacks a consumer enabled are asked for the scans
before them. A consumer that polls keeps the scans it saw; those between two reads, and
those before its first, come only from a fallback.

An echoed number with no scans, as YTO answers for a waybill not scanned yet, is no history
(`NoHistoryError`): inconclusive, not a failure of the lookup. It has no `listed` reason: the feed
echoes a number YTO never issued the same way. Recognition therefore knows a waybill only
once YTO has scanned it, and that echo leaves the check unanswered rather than ruling YTO
out. The G and D waybills that detection leaves to recognition, a letter and eleven digits
that Colis Privé's numbers share, are asked this way. Archived histories, and a YTO Global
shipment's legs before an overseas centre scans it, use separate website flows and are
outside this adapter's scope.

## Testing

Set `YTO_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/yto/adapter.live.test.ts`.
