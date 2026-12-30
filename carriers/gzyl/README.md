# GZYL

Tracks shipments of GZYL (广州云链货运代理有限公司), a Guangzhou forwarder, on its own tenant of
the Hualei (华磊) forwarder platform. [Tianhui Hengyuan](../thhy/README.md),
[JRT](../jrt/README.md), [Meiteshun Logistics](../mtscn/README.md),
[Mayi Yinfu](../mayiyinfu/README.md), [BYHD](../byhd/README.md), [BYT](../byt/README.md),
[MeiHoo Pegasus](../meihoo-pegasus/README.md), [Pengyou](../pengyou/README.md),
[Kun Express](../kun-express/README.md), [JHGJ](../jhgj/README.md),
[SPT Express](../sptexp/README.md), [Huaya Express](../huaya-express/README.md),
[Lingdong International](../lingdong/README.md), [Meso-global](../meso-global/README.md),
[SHENGAO](../shengao/README.md), [Wiio](../wiio/README.md),
[Yilong Logistics](../yilong-logistics/README.md) and [YouBang Express](../youbang-express/README.md) run
tenants of the same platform; they share the client in [hualei.ts](hualei.ts) and keep their own hosts and
status maps.
[Jin Yu Xiang Logistics](../jinyuxiang/README.md), [Shenshijie Logistics](../shenshijie/README.md),
[Xinghe Freight](../xinghe-freight/README.md) and [Yusuda](../yusuda/README.md) track on GZYL's own tenant.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `134.175.243.207:8082`, the platform's documented track interface. It answers JSON encoded in
   GBK, with one record per order and its rows. When it says it holds no row (`未查询到轨迹`),
   or, as some tenants do for an unknown number, answers one record that only echoes the number
   as its reference, without an order id, another number or a row, the adapter posts the same number as the `documentCode` field to `trackIndex.htm`, the
   tracking page the tenant's site opens. The number ends with a line break, as the form's text area can send it: some
   tenants' pages read only a number so ended and answer an empty waybill, without the number, for any other. The page answers an unknown number with an empty
   waybill that only echoes the number, which is the only not-found; on
   [LJS's](../ljs/README.md) older tenant, with its bare search form, no waybill and the number not
   echoed, which is not-found there alone (`bareUnknownPage`). A tenant reached only through a
   relay that passes on the track interface and serves no page, as [Raydo Logistics](../raydo-logistics/README.md)'s
   is, takes the no-row answer as not-found itself (`trackOnly`). An order without pieces,
   destination or scans yet shows the number as its tracking or transfer number too, and has no
   history yet. It also shows the
   platform's own row for an order without scans, which some tenants' interfaces leave out.
   Some tenants answer the posted number with a picture check (`请完成安全验证`) in place of the
   page: a form that keeps the number and asks for the four capitals and digits of a picture drawn
   for the session at `imageServlet.sv`, or for the result of the sum it shows, such as `12-11=?`.
   The adapter fetches the picture with the session's cookie, reads it with the shared text model
   (`ocr.ts`) and posts the number with the answer; a refused or unread picture takes another, up to
   three within the budget, and a check left unsolved is a challenge. The model drops most minus signs,
   so digits before the equals sign without a plus are a subtraction. GZYL's own tenant asks for none.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs. The
   first attempt gets half of the budget.

No account, key or browser is needed. The trackers answer plain HTTP only, on a
bare address; the shared transport allows it. Portal links use plain HTTP, and the weekly canary,
which takes HTTPS only, lists the carrier instead of probing it.

## Notes

- The service matches a number exactly as written: the order's tracking number, the shipper's
  reference, the waybill code or the channel's transfer number, dashes included. A record counts
  only when one of those is the whole number asked; otherwise the error names the record's
  fields that hold the number, a child parcel's list included, without their values, or failing
  that the shapes of the record's own numbers, letters and digits counted. Two orders under one reference stay
  inconclusive. [BYHD's](../byhd/README.md) page hides the number it found an order by, so there
  a lone record counts for the one number the page's form echoes back. So does an order the page
  shows without a tracking number yet, under the shipper's reference alone, when the catalog's rules
  give the tenant the number asked, as on [TongXi's](../tongxi/README.md). [JRT's](../jrt/README.md)
  interface stops returning JRT's own number once the delivering carrier's takes the tracking
  number, so there a lone record holding none of a JRT number counts for it, and so does a lone
  page waybill whose form echoes that number alone; [Lingdong's](../lingdong/README.md) tracker
  does the same with its SZLD numbers.
- GZYL writes a shipment's timeline ahead: every row carries the same creation time, days before
  most of the scan times. A row the track interface says was written more than twelve hours
  before its own clock is a forecast, not a scan, and is held back on every tenant; the margin
  leaves room for a destination's clock, up to six hours ahead of Beijing's, on the tenants that
  keep their rows' wall clocks (below). A row written in the same second as such a row, more than
  six hours before its own clock, is the same script's and is held back too. GZYL writes its own,
  Jin Yu Xiang's, Shenshijie's, Xinghe Freight's and Yusuda's whole feed as one such script, from one template to a delivery no later
  scan followed: there a second in which a row was written more than half an hour before its own
  clock is the script's, and every row of it but the order's registration is held back, however
  soon its clock. So is a second whose rows are dated more than a day apart: the platform can
  write the whole script after the days it dates, up to an import customs hold, and scans are
  written as they happen. A universal provider's copies of these five carry no creation times, so every
  one but the registration is set aside when the provider's answer is read. The script dates the
  registration ahead too, and it shows once its clock has passed; so does the collection that opens
  [MTSCN's](../mtscn/README.md) script. The page shows no
  creation times, so a row dated after the lookup on Beijing time is held back too. An order
  whose rows are all held back has no history yet. Either way the clocks of the rows written
  ahead are named, in `written_ahead` or the error, and the rows are kept as planned steps, so
  that a universal provider's copies of them are set aside too: GZYL's order row alone is kept while the script fills a provider's
  history. The record's own summary status is not read; the stage comes from the rows kept,
  except under a tenant that names the status of a moving order: a record with it whose rows
  show nothing past the registration, and none held back, is in transit (JRT). MTSCN's status of a
  shipped order tells one whose rows it deleted from one with no scan yet. A
  row a tenant names as a notice, such as a flight booked before it flies, is a forecast: it
  keeps the stage of the scan before it, with no source of its own, and decides no status.
  After a row a tenant's map reads as returned, a move or a delivery is the parcel going, or
  delivered, back to the sender, and is returned too, until a row says the shipper received
  it: the rows after that are the parcel sent again, and the shipper's receipt is then an
  exception, a problem on the way, since an app holds a return over the moves after it.
  A tenant whose rows say when the sender has the parcel (`returnArrives`) reads the start of a return
  as an exception instead, and the moves after it as the return under way until that delivery. A
  delivery within hours of the start, with no move between, is the recipient's after all, and so is
  one after a row that says the parcel is sent again (`sentAgain`).
  A row that accepts the parcel again after it was accepted and moved on, such as the receiving
  point's arrival written a second time, a line's warehouse or the destination's post taking it in,
  is a hand-over on the way and in transit. The first acceptance stays, even when the platform's
  clocks sort it after rows of the line.
- GZYL's script ends in a delivery row the platform writes in an evening batch, at a clock the day
  after the script's last row and in Beijing's office hours whatever the destination, Mexico's and
  Canada's included. Readers who got no parcel marked it wrong. On a record with rows written
  ahead, a delivery row is held back and named with them; on one written as it happened, it is a
  scan. The page shows no creation times, so a delivery row it shows is held back and named too.
  Xinghe Freight's records, on the same tenant, are read the same way.
- Rows coded `CO_C_CR` come from the platform's custom track product (轨迹定制), which writes
  them to a script: on Tianhui Hengyuan they read like China Post's scans, all on one second of
  the minute, and on Mayi Yinfu they have the parcel abroad before it reaches the airport. Each is
  written at its own clock to the second, at a fixed lead after the departure from the operations
  centre: on ED POST a day and a second after it, while the flight rows people add come after their
  clocks. They are held back on every tenant and named like rows written ahead.
- The platform's own Chinese rows, the order data received (货物电子信息已经收到), the receiving
  point's arrival (到达收货点) and the departure from the operations centre (货物离开操作中心), the
  last two also as a warehouse script writes them, carry a scan template where a tenant records
  them, so readers outside China get them in their language.
- A record's product (`productKindName`) is the service name, in English where every Chinese
  term of it is known ("欧洲DHL快线-A" is "Europe DHL Express Line-A"), else as written.
- Rows carry wall clocks without an offset, abroad too, on the trackers' Beijing clock: rows
  at the destination were shown up to seven hours before their clock read as UTC, earlier than
  the destination's own clock allows, and on the destination's clock some delivery rows would be
  written before they happened. Every row is read on Beijing time, as on the other tenants
  except Mayi Yinfu, where a row copied from the delivering carrier without a place can come on
  that carrier's clock, and rows copied from USPS, which [Kun Express](../kun-express/README.md) and
  [Huaya Express](../huaya-express/README.md) keep on the facility's clock and other tenants on both
  ([usps-rows.ts](usps-rows.ts)). Each scan keeps the platform's clock when its row was written as
  `written_at`, from the track interface: a row written as it happens is written minutes after
  its clock, so stored rows show which clock a destination's rows are on.
- One feed of the last mile's scans is off that clock on any tenant that has not judged the row: the rows in
  capitals under `GB` or `ES` alone ("OUT FOR DELIVERY") are on that country's clock, as CTT Express's own rows for
  the same scans show ([europe-rows.ts](europe-rows.ts)), and so are the rows under that code after them, whatever
  their words. The feed's airport and customs steps stay on Beijing time.
- Rows are listed by instant: a row on a zone the tenant knows is placed by its time there, not by its digits, and a
  row whose clock nothing names is placed on the zone of the row beside it.
- The platform can write a partner's row again. A copy written after a European clock change
  reads the partner's clock an hour off: Meso Global's DHL rows written in summer time came again,
  written after the change, an hour later. Of two rows alike but for clocks an hour apart, the one
  written later is dropped only when the writes are at least a day apart.
- A line's staff type some rows by hand and can mistype the year: a parcel of November 2026 leaves the warehouse in 2011.
  A row the platform wrote ten months or more after its clock, on a record whose other rows were written in time, takes the
  year that puts it in the fortnight before its writing, and is left out when none does.
- GZYL leaves a row's place empty and writes the town after some wordings, as in "Leaving the
  sorting center" followed by the town, a postcode sometimes before it. The adapter reads that
  town and the postcode as the place, so a wording reads the same for every town. A row can also name its city after the wording, in brackets,
  China Post's full-width ones included. After an English wording the city becomes the place; a Chinese one keeps it
  as written, and the status map reads it without the city.
- A record that names its channel and the channel's transfer number hands the parcel over when
  the channel label is in the platform's table, the delivery carrier's own detection offers the
  number and it serves the destination. The table holds Swiss Post's labels, the destination of
  every record seen; no live record has named a channel yet. On a tenant that names the carriers
  it hands records to unnamed, such as JRT's DHL, a number such a carrier's own high-confidence rule
  claims whole is that carrier's under a channel too, unless the label names another carrier: in the
  table, or by a catalog name or brand among its Latin words. The page names no channel or service,
  so a channel's partner is read from the interface alone; the page applies a tenant's own-number
  rule and the partners it hands to unnamed as the interface does. A tenant whose rows name the
  number the parcel goes on under, as BYT's "the new tracking number is …", gives the newest one
  as the delivery carrier's when the record has no transfer number, under the same rule, and so
  does the invoice number, which [Wokexp's](../wokexp/README.md) line fills with Poste Italiane's.
- A tenant can name the carrier whose scans its line copies under that carrier's waybill, as
  [HJYT's](../hjyt/README.md) and [Qyun's](../qyun/README.md) copy iMile's, a shape that carrier
  shares with others and no rule ties to it with high confidence. The record is that carrier's
  when its own detection offers the tracking number, it serves the destination, a row is one of
  its copies, as the tenant tells them, and no channel names another carrier.
- A tenant can name the brand a row hands the parcel to, as [Lingdong's](../lingdong/README.md)
  "Parcel handed to DPD". The delivery carrier's number is then that brand's when one of its
  networks fits it, alone or by a preferred rule such as DPD Switzerland's depot range, serves the
  destination and no channel names another carrier.
- A record's `consignee_name`, or the page's recipient column, is the recipient's name, and its
  `consignee_address` and `consignee_postcode` their address. Who signed a delivered parcel is the
  delivery row's `track_signperson`, the name after "signed by" or 签收人 in its wording, or the
  record's `trackSignperson`; a number or a word such as "OK" names nobody. The fields for the sender, the
  weights and the number of pieces, and a row's `track_zippost`, are empty on every record seen and
  not read. Fees, signature images and delivery photos are left out.
- Where USPS, GOFO or SpeedX say they left a parcel ("Delivered, In/At Mailbox", "Delivered. Position: Lobby"),
  in the rows a tenant copies, is the `delivery_note`, and the hours USPS promises as it sends the parcel out are
  the estimate, on that scan's own day. A row on Beijing time alone gives none, since its day can be another.
- A copied sentence that names the courier of the round, as J&T Express's in Spanish does, gives `courier_name`.
  A site's code in the name's place gives none, and neither does a parcel that went back to its sender.
- A row's wording is shown whole, with the postcode and the signatory it names. A postcode in its
  place, with a country's letters before it (`CH-`) or not, is a part of the place of its own:
  `Example Town, 00000`. The status maps read the row without them (`hualeiScanText`), and so do
  the comparisons between rows; a date's year stays. A row stored without them, or with the
  postcode beside the town, is taken over by the scan with them ([identity.ts](identity.ts)).
- A line can write the offset of a row's wall clock after its place, "HK+08:00" or "31000000;+08:00"
  after China Post's code for an office, on one of a scan's two copies. The place is read without the
  offset, and a bare number is no place.
- Some tenants print "SYSTEM" or "Delivery Location" in a row's place when it has none, or "海关",
  Chinese for customs, on a customs row, and a relayed label row can read "US, SYSTEM, SYSTEM"; those
  are not read as a place, and a row stored with one is taken over by the same row without it. So
  is Poste Italiane's "dalla sede operativa di" before the depot that delivers.
- A row can write its place again at the head of its wording ("US, SYSTEM, SYSTEM, Shipping Label
  Created"); the wording is read without it, and a tenant whose rows were stored that way takes
  them over ([identity.ts](identity.ts)).
- GBK has no room for some spaces, so a space between two words, or between a month and its day,
  can arrive as `?`; scan text reads it as the space it was, and a row stored with the `?` is taken
  over by the same row with the space. GBK has no ô, ç or î either: in the French words a
  destination post's rows use ("bient?t", "re?u", "dép?t", "bo?te") scan text puts the letter back.
- GBK has no room for some scripts either: a partner's row in Hebrew arrives with each letter a
  `?`. When a row's wording or place is only question marks, spaces and punctuation, the adapter
  posts the number to the tracking page, which is UTF-8, and takes that wording and place from the
  page's row on the same clock that reads the same where the interface has no `?`. The row keeps
  the interface's kind code and creation time. Without a page that shows the number as one
  shipment, the row stays as it came. A place whose letter GBK lacks, as a German town's ö, comes
  with a `?` for each byte of the letter's UTF-8 ("K??ln"), and the page shows those bytes read as
  Latin-1 ("KÃ¶ln"): such a place is taken from the page and put right. A wording keeps the marks
  it came with, as the status maps know it.
- A partner's row can come with its markup, escaped or not, such as DHL's help link; scan text
  keeps the words without it.
- A row worded with a mark alone, such as ".", names nothing: a row with a place reads as that
  place, one without is left out, and a row stored with the mark is taken over by its place
  ([identity.ts](identity.ts)).

## Limitations

GZYL's records on a scripted line show no scan after the order, and name no delivering carrier or
number.

A reference stored without its dashes, as `normalizeTrackingNumber` stores every number, is not
found: the tracker matches it only as written. A record with the delivery carrier's number
but no channel label hands nothing over, except on a tenant that names the carriers it hands
records to, as [Mayi Yinfu](../mayiyinfu/README.md) does, or whose scans it copies, the carrier a
product names, as [JRT's](../jrt/README.md) line to Ireland names FedEx.

## Numbers

GZYL's waybills are YL, ten digits and YQ, made by a Hualei number rule. Many forwarders end
their numbers with YQ and Yili International's are YL, nine digits and YQ, so the rule has low
confidence and recognition asks the tracker. GZYL's own tracker answered every parcel the app
tracked in the `YL738` series, and no other carrier's rule takes the layout, so `gzyl-2` names
GZYL for that series at high confidence. Since the page tells an unknown number from an
order, recognition knows an order before any of its rows is due, on every tenant of the platform
that recognition asks. The corpus holds a number a public review gives, which GZYL's tracker
answers, beside synthetic ones. The tracker accepts both the waybill's tracking number and its reference number.

## Links

The help link is the contact page on yunlianhouyun.com, the company's own site, over plain HTTP as
that site serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/gzyl`, with `GZYL_TRACKING_NUMBER` and optionally
`GZYL_UNKNOWN_NUMBER` set outside the repository.
