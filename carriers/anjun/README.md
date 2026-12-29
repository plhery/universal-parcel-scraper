# Anjun Logistics

Anjun (安骏物流) is a Shenzhen cross-border logistics company with lines to Latin America,
Europe and North America. Its Brazilian arm, Anjun Express, carries marketplace orders such as
Shein's from its warehouse in China to the door, or hands them to Correios, and carries parcels
sent within Brazil. Tracked through the lookups its two tracking pages make.

## How it works

1. `direct`: one `GET https://trackserver.bailidaming.com/open/website/track?trackNo={number}`,
   as the tracker on `anjuntrack.com` sends it. The JSON reply lists the scans, newest first,
   and echoes the number in `extra.trackNo`.
2. `retry`: one more try when the first fails to reach the service or hangs. The first gets half
   of the budget.
3. `brazil`: when the tracker does not know the number, or has no scans for it, one
   `POST https://track.anjunexpress.com/track/open/website/query` with `{"trackNos": number}`, as
   the tracking page on `anjunexpress.com` sends it, with the same `token`. Anjun Express's
   service knows parcels sent within Brazil that the tracker never sees. It answers a number it
   has no scans for with an empty record, so the tracker's answer stands then.
4. `trawl`: when Anjun Express answers with its firewall's check, the browser service opens
   `https://track.anjunexpress.com/`, whose script passes it, and the `brazil` request is sent
   again with the cookies the browser got and its user agent.
5. Within `direct` or `retry`, once the tracker's history of a parcel from abroad has reached
   Brazil, the same request to Anjun Express, within at most 5 s and half of what is left of the budget. Its page lists the
   flight's arrival in Brazil and the customs clearance, which the tracker leaves out: scans whose
   code the tracker lacks are added. A firewall check there is passed in the browser too when it
   fits in the budget with a share left over. Its failure or silence leaves the tracker's answer as it is.

- The request needs a `token` header: the time in Beijing as `yyyy-MM-dd HH:mm:ss`, encrypted
  with the RSA public key in the page's script, the same for every visitor. The adapter builds
  it for each request. The tracker needs no cookie, account or browser.
- Without the header, or with a time more than a few minutes off, the service answers an empty
  HTTP 403, which the adapter reports as a refusal. A host whose clock drifts gets the same.
- The page first asks `/open/website/orderPackageType` for each number, which only echoes the
  numbers back. The adapter skips it.
- An unknown number is `{"code":500,"msg":"未找到单号"}` ("tracking number not found"). A number
  the tracker knows before its first scan gets `无此单号轨迹信息!` ("no tracking information for
  this number") instead: no history of a parcel it lists, a label Anjun has not scanned yet. Any
  other non-200 `code`, such as `轨迹接口异常` ("trace service error"), is inconclusive.
- A SafeLine firewall sits in front of both services. Its block page is reported as a challenge.
  In front of Anjun Express it answers every request without its cookies with HTTP 468 and a
  script check, also reported as a challenge. A plain client does not pass the script; a browser
  does in a few seconds. The cookies it gets are kept in memory for at most 30 minutes, or until
  they expire or the check comes back, and serve the lookups made meanwhile, recognition's
  included. Lookups that meet the check while the browser is passing it wait for that pass,
  and open their own only if it fails. Recognition never opens the browser.
- The history must echo the number asked.
- Recognition makes the same requests, without the one for the scans the tracker lacks.

## Notes

- Each scan's `date` is a wall clock to the second. A scan whose `extraData` states its offset,
  `srcOffset` in seconds with `dateInSourceZone` 1, is dated on it. One history goes from China's
  clocks to Brazil's, so the other clocks stay `local_time`, except for the scans in Brazil: those
  placed in a town and a Brazilian state (`Town / UF`, or the state spelled out, which is read as its
  two letters), and the Brazilian line's, from the flight's
  arrival to the release to the last mile, which are worded in Portuguese and placed nowhere. They
  are on Brasília's clock, São Paulo's, wherever the site is: the tracker states that offset in
  states an hour behind too. On Anjun's clock in China, the courier terminal's receipt fell
  before the flight's arrival in Brazil. A reply naming another destination country leaves them
  local. Anjun Express writes the day first (`dd-MM-yyyy HH:mm:ss`) and states no offset; its digits
  are the tracker's for the same scan, so its scans in Brazil are on Brasília's clock as well.
- Anjun Express spells its codes apart (`statusCode`, as `transfer_in_storage`); the same map
  reads them. It tags every row of a parcel from abroad `CROSS_BORDER`, which its page does not
  show. Its `collected` is the collection from the sender, the first scan of a parcel sent
  within Brazil. Its place is kept as the town and state it gives (`Town / UF`); the note it
  shows under a collection, its sites, coordinates and photos are not read. A
  collection names the sender's street before the town and state: the street is not kept.
- The `stateCode` stages each scan. The tracker spells codes with stray spaces and mixed case,
  as `LM _has _collected`, so the map reads them in lower case without spaces. A code the map
  does not know falls to the shared wording rules. The codes the page's script sorts parcels by
  are mapped too, though no reply has shown them yet.
- Scan lines come in English for the legs in China and in Portuguese for those in Brazil. A
  failed delivery's reason (`extraData.problemType`) and the detail the page shows beside a line
  (`extraData.statusDetail`) follow the line. So does the note the page shows under it, without
  e-mail addresses or the sentences that send to customer service ("Dúvidas: …"). A delivery's
  note that says who took the parcel ("Recebido por …") also gives `signed_by`.
- The recipient's street, number and district (`extraData.logradouro`, `numero`, `bairro`), which
  the page shows beside some lines, are `receiver_address`. Anjun Express gives the destination's town
  and state instead (`destination`). Coordinates, facility addresses and
  the proof-of-delivery file are not read.
- A row's `operateUserName` is the courier who made the scan. On a round, a failed attempt or the
  delivery it gives `courier_name`; on a collection it is the one sent to the sender, and is left out.
- The page shows the destination's country code from `extra.countryCode` when the reply has one;
  the adapter keeps it as the destination country. Anjun Express carries parcels within Brazil,
  so its answers have Brazil as their destination, and a scan without a place takes a Brazilian clock.
- Returning to a sorting centre after failed deliveries is an exception: the parcel can still go
  out again.
- A failed delivery whose reason is "Pacote não pertence à Base" is in transit, not a failed
  attempt: the parcel reached a delivery base that does not serve its address, and the next scan
  is the parcel back at a transit centre. Nobody tried the door.
- A failed delivery whose reason is "O pacote foi interceptado" is an exception: the parcel was stopped on its way and
  goes back to the sender, without an attempt at the door.
- `delivering` mostly files moves between transit centres; when its wording says "saiu para entrega",
  it is the courier's round to the recipient, out for delivery.
- The reply names no destination carrier's number, so there is no hand-off.

## Limitations

- No expected delivery, weight or service.
- The tracker also answers Anjun parcels under the Correios number they carry in Brazil. The
  adapter takes only Anjun's own numbers; Correios numbers stay with Correios.

## Numbers

Most Anjun numbers are `AJ`, a six-digit date (`yymmdd`) and nine digits. Complaints and
aggregator samples give this shape and Anjun's tracker knows each of them, so `anjun-aj` claims
it. Its tracker also lists parcels whose fifteen digits hold no date, which no public page shows:
`anjun-aj-undated` only suggests Anjun for those, and recognition asks its tracker. Parcels for
Brazil also carry `KW`, thirteen digits and `BR`, which Anjun's tracker answered with their scans.
iMile's parcels carry the same reference and no public page shows one, so `anjun-kw` only suggests
Anjun and recognition asks both trackers. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

The tracker on `anjuntrack.com` keeps the numbers it shows in `t` on `/trackQuery`, separated
by commas, so `anjuntrack.com/trackQuery?t={number}` opens one parcel. The Portuguese site
`pu.anjuntrack.com` uses the same address, and the home page's search form sends `orderNum` to
`/trajectory`. Anjun Express's own page, `anjunexpress.com/trackPackage`, takes `tracking`. A
Correios number in one of these links is detected on its own.

## Testing

`npm run test:carriers:live -- carriers/anjun`, with `ANJUN_TRACKING_NUMBER` and optionally
`ANJUN_EXPRESS_TRACKING_NUMBER`, a parcel sent within Brazil, and `ANJUN_UNKNOWN_NUMBER` set
outside the repository.
