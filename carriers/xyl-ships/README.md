# XYL-Ships

XYL-Ships is a Chinese forwarder whose site is xylships.com. 17TRACK lists it as FXYL, the name
the catalog keeps as an alias. 17TRACK's XYL is another company, Xingyuan International Logistics,
which the catalog files as [XYL](../xyl/README.md).

## Retrieval

The site's tracker renders in the browser from a JSON service on another host. `direct` asks it
the same way, `GET https://siking-track.com/api/tracking/?transfer_no=<number>&documentCode=<number>`,
with no session, account or verification. `retry` repeats only a network failure within the lookup
budget.

The reply must name the requested number as its `transfer_no`. Each scan states its time with an
offset (`+08:00`), so events carry instants. The scans arrive newest first; their `order` field is
the order's id, not a position. Places and wordings come with quotes and ampersands escaped for
HTML (`&#039;` for an apostrophe), which the adapter reads back. The recipient's street and town become
`receiver_address`, and the reply's country `destination_country`. The sender's address and the
customer reference are not read.

`code: -1` with "未找到对应的物流订单" (no matching logistics order) is not-found. Any other
non-zero code is inconclusive.

## Numbers

XYL-Ships publishes no number format and no public page shows one of its numbers. Numbers made
of NUDE, ten digits and EX are its own: 17TRACK files their histories under FXYL, and no other
carrier's rule takes the shape, so the rule has high confidence. Numbers of XLWL, ten digits and
EX or EXP have the same layout, and XYL-Ships's tracker answers them with whole histories, so a
second high rule takes them. Readers also type a waybill without the suffix the tracker needs: the
rules take NUDE or XLWL and ten digits too, and the adapter asks a bare NUDE number with EX and a
bare XLWL one with EXP, then EX, and gives the whole waybill it found as the canonical number. Numbers of FXLP, ten digits and DH get the same answers from its
tracker, and 17TRACK files them under FXYL, so a third high rule takes them. The corpus holds
synthetic ones.

## Limitations

The tracker shows no expected delivery. The last mile's rows come as XYL-Ships's English wordings,
without the delivering carrier's name or number. The delivery round and the delivery are written
from the route's plan, not scanned: they are entered in China's office hours, at the destination's
night, a day or so apart, nothing follows them, and readers said parcels shown delivered never came.
The adapter holds them back as written ahead (`written_ahead`, `planned_events`) whatever their
clocks ([`written.ts`](../../core/result/written.ts)), so the parcel keeps the stage of its last
scan, and an answer with only those has no history. Providers' copies of them are set aside too.

## Links

The site's only contact is an email on its home page. Its `/contact` route redirects there, as
every deep link does, so the help link is the home page.

## Testing

`XYL_SHIPS_TRACKING_NUMBER=<number> XYL_SHIPS_UNKNOWN_NUMBER=<number> npm run test:carriers:live -- carriers/xyl-ships`
