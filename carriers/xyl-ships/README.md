# XYL-Ships

XYL-Ships is a Chinese forwarder. Its site, xylships.com, no longer opens, but the service behind
its tracker answers. 17TRACK lists it as FXYL, the name the catalog keeps as an alias. 17TRACK's
XYL is another company, Xingyuan International Logistics, which the catalog files as
[XYL](../xyl/README.md).

## Retrieval

The site's tracker read a JSON service on another host. `direct` asks that service,
`GET https://siking-track.com/api/tracking/?transfer_no=<number>&documentCode=<number>`,
with no session, account or verification. `retry` repeats only a network failure within the lookup
budget.

The reply must name the requested number as its `transfer_no`. Each scan states its time with an
offset (`+08:00`), so events carry instants. The scans arrive newest first; their `order` field is
the order's id, not a position. Places and wordings come with quotes and ampersands escaped for
HTML (`&#039;` for an apostrophe), which the adapter reads back. The recipient's street and town become
`receiver_address`, and the reply's country, a code or an English name, `destination_country`. Its interface has a sender's and a
recipient's name too, but no reply gives them. The rows in the destination city are placed at the recipient's town
as the order gives it. An order can give the whole address there, as on its street line: that place
keeps only its parts without a number, the town, so a parcel on its way to the post office is not
shown at the recipient's door.

`code: -1` with "未找到对应的物流订单" (no matching logistics order) is not-found. Any other
non-zero code is inconclusive.

## Numbers

XYL-Ships publishes no number format; readers' reviews show its numbers. Numbers made
of NUDE, ten digits and EX are its own: 17TRACK files their histories under FXYL, and no other
carrier's rule takes the shape, so the rule has high confidence. Numbers of XLWL, ten digits and
EX or EXP have the same layout, and XYL-Ships's tracker answers them with whole histories, so a
second high rule takes them. Readers also type a waybill without the suffix the tracker needs: the
rules take NUDE or XLWL and ten digits too, and the adapter asks a bare NUDE number with EX and a
bare XLWL one with EXP, then EX, and gives the whole waybill it found as the canonical number. Numbers of FXLP, ten digits and DH get the same answers from its
tracker, and 17TRACK files them under FXYL, so a third high rule takes them. So do numbers of STK,
ten digits and EX, and of STKQ, ten digits and DH, the initials of the tracker's host: two more high
rules take them. A NUDE or FXLP waybill typed with a slip in its letters, as `E` or `RX` for `EX` or
`FLXP` for `FXLP`, is read with them right ([`letterSlips.ts`](../../core/detection/letterSlips.ts)).

Readers also type a NUDE or XLWL waybill a digit short or long. The adapter refuses such a number
before asking, and `xyl-ships-mistyped` names XYL-Ships for it, so the refusal tells the reader to
check the number.

## Limitations

The whole history follows a template. The tracker's service describes its interface at
[siking-track.com/api/swagger.json](https://siking-track.com/api/swagger.json): an order's rows
come from template rows with a day offset, a time window and a place taken from the order (the
sender's city, the destination country, the recipient's town and postcode), up to a delivery on the
order's planned day, `days` after its upload, which an order can be set to sign automatically. An
order's rows are written at once, with consecutive ids, and those after the first fall in China's
office hours. No row, field or other endpoint (`/api/selectTrack/` gives the same rows) names a
delivering carrier or its number, and the tracker shows no expected delivery.

None of the template's rows is a scan, the first and those whose clocks have passed included: the
delivery round and the delivery are entered at the destination's night, a day or so apart, nothing
follows them, and readers said parcels shown delivered never came. The adapter knows the template's
rows by their wording and holds every one back as written ahead (`written_ahead`, `planned_events`)
whatever its clock ([`written.ts`](../../core/result/written.ts)). Rows in other words, a flight's
or customs', are entered for the parcel alone and stay scans. An answer with only template rows has
no history. Providers' copies of the template's rows are set aside too, so no provider is asked
about its parcels ([COVERAGE.md](../../providers/COVERAGE.md)). Since the template is written at
once and only those few rows come later, a number is looked up at most every six hours.

## Links

No page shows a parcel, so the catalog gives none (`portal.noOfficialPage`). xylships.com answers
with another site's expired certificate, and the host its tracking form asks no longer exists.
siking-track.com, where the service runs, is the forwarder's back office and opens on its login.

## Testing

`XYL_SHIPS_TRACKING_NUMBER=<number> XYL_SHIPS_UNKNOWN_NUMBER=<number> npm run test:carriers:live -- carriers/xyl-ships`
