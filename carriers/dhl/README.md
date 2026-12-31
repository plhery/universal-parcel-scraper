# DHL

DHL Paket and German tracked mail, through the public recipient endpoint behind
`www.dhl.de`. DHL eCommerce is [dhl-ecommerce](../dhl-ecommerce/README.md);
numbers of other DHL divisions are rejected by this endpoint and reported as
such.

## How it works

1. `direct`: `GET /int-verfolgen/data/config` opens a cookie and CSRF session,
   then `GET /int-verfolgen/data/search?piececode=…` is sent with the
   `verfolgen-CSRF-token` and `verfolgen-wg` headers DHL's own page sends, and
   `language=de` for a lookup whose `language` is German, `language=en` for any
   other. DHL words its scans in German or English and answers any other
   language in German. The token rotates through a response header. The session is kept in memory and
   replaced after 100 minutes. A rejected session (redirect, 401/403/419, or a
   non-JSON body) or an interrupted read gets one fresh session inside this
   step, as does a 404 or 410 for a session kept from an earlier lookup; a fresh
   session rejected outright goes straight to `trawl`.
2. `trawl`: only when a browser service is configured, and only after a
   rejected session or a network failure. The service solves the tracking page
   (`skipHttp`, up to tier 3); its cookies and user agent seed a new HTTP
   session, which is kept for later lookups.
3. `point`: only with `DHL_DEVTOOLS_WS_ENDPOINT`, a Chrome reached over the DevTools
   protocol that does not announce itself as automated, and only for a parcel that waits
   for collection, a five-digit postcode and a record that offers more for one
   (`mehrInformationenVerfuegbar`). DHL names the branch or Packstation for the recipient's
   postcode alone, and refuses the `shipment` POST below for it, with a general HTTP 406, to
   plain HTTP and to the browser service. So the page is used as a reader uses it: the cookie
   question is declined, and the postcode typed in the form and sent. The waiting scan of the reply
   links the place ("Packstation 123, street, postcode town", "Filiale street, postcode town"), and
   `hasPickupLocationMismatch` with `dropPoint` names the one a parcel was moved to.

Lookups are serialised per instance, so two parcels never renew the session at
once.

The `point` step comes after the history and never changes or fails it. A visit takes about ten
seconds, so its answer is kept: the page is visited once for a parcel's wait and postcode, one parcel
at a time and twenty times a day at most. A refused postcode is not asked again for the parcel, since
DHL locks one after a few, and is told as `dpd_postcode_verified: false`. After a refusal of the
browser no parcel is asked for two hours. The answers and the refusals outlive a
restart where the host keeps the adapters' holds, numbers and postcodes as tags.

The place's opening hours (`pickup_hours`) come from the public finder DHL's page links it to, which answers
plain HTTP: a place with a number is asked by its postcode and number (`10115:999`), another by its address,
and only the one branch at that very address counts. The finder leaves out a day the place is closed and
writes `holiday` for a day of the shop's own leave. Its other times are the last to hand in a letter or a
parcel. A Friday night's hours after midnight stand under Friday and are told as Saturday's. A place that is
out of service, opens again on another day than its week has it, or carries a remark about Christmas or a
strike gives none. The finder says `future` of any place shut today and tomorrow, so that word alone does not
count. Before a public holiday nearly every branch carries "Geschlossen am 01.01." as such a remark, its
ordinary hours unchanged: that day is told as closed, and the week stands.

When DHL holds several shipments under the number, the record asks for the
recipient's postcode (`plzBenoetigt`). Given one, the adapter sends it as DHL's
page does: a JSON `POST /int-verfolgen/data/shipment` with the number, the
postcode and the record's `international` flag, which answers like `search`. It
asks for English whatever the lookup's language, because a refused postcode is
read by its English wording. It
sends nothing when the record asks for the sender's postcode (`isShipperPlz`) or
the shipping date, or names no shipment. DHL seldom asks, so no form should ask
for the postcode as a parcel is added: the catalog lists it as `pickupInput`
alone, and an input-required error, recognition's included, is how a consumer
learns that DHL holds the parcel behind one.

## Notes

- `JVGL` numbers belong to [DHL eCommerce Netherlands](../dhl-ecommerce-nl/README.md):
  this endpoint answers them as another DHL service, but one that DHL Paket
  delivers in Germany with DHL Paket's own scans.
- `JD01` piece identifiers belong to [DHL Express](../dhl-express/README.md):
  this endpoint answers them as another DHL service too. Typed with the
  label's `(J)`, as `JJD0146`, they go to DHL Express as well: this endpoint
  then shows only the last-mile scans DHL Paket adds when it delivers the piece.
- `JJD` licence plates are shared by DHL's European parcel networks. The digits
  after `JJD` name the network that issued a plate, and detection gives the
  plate to it: `000090` and fourteen to sixteen digits more to
  [DHL eCommerce Netherlands](../dhl-ecommerce-nl/README.md), `000061`,
  `000062`, `000064`, `000268`, `000269` or `000368` and fourteen more to
  [DHL eCommerce Iberia](../dhl-ecommerce-es/README.md). This endpoint holds no
  record of those, or only part of the way of one that crosses a border, so a
  parcel filed under DHL with one it does not know is handed to the issuer's
  tracker (`deliveryHandoff`). Every other plate is DHL Paket's. Plates that
  cross networks, such as `149` and `000030` ones, also appear on the Polish,
  Dutch and Iberian trackers, whose adapters read them when their carrier is
  named. A plate of `JJD` and sixteen digits is the length Yodel, now InPost's
  UK network, prints, so it only suggests DHL after
  [InPost](../inpost/README.md).
- A tracking service can show a parcel this endpoint has no record of under the name of
  another DHL network: DHL eCommerce Netherlands for a `000030` plate, DHL eCommerce for a
  `UR…DE` item its Webtrack follows. The parcel is then handed to that network's tracker,
  which confirms it with its own scans (`deliveryHandoff`). DHL Express is not asked this
  way, as services name it for any plate.
- DHL Paket's `JJD` rule takes any plate. The rule before it lists the plates
  other networks issue, so for those DHL is only a suggestion and the issuer's
  rule decides. A network's new issuer goes in both rules.
- A plate typed without its `(J)`, as `JD` and eighteen digits outside the
  `JD01` range, is still DHL Paket's: DHL's global tracking lists that form as
  the piece of a DHL Paket shipment. It only suggests DHL, because this
  endpoint's answer for that form is unconfirmed. A plate of `JD`, `000030` and
  eighteen digits is a `JJD000030` plate typed the same way: the number gets its
  `J` back, which this endpoint and the universal providers need.
- `R`, a letter, nine digits and `DE` are Deutsche Post registered letters,
  national and international. This endpoint answers them from Deutsche Post's
  letter tracking, the lookup deutschepost.de embeds as well, so they are DHL's
  when their S10 check digit holds rather than international mail. A letter
  without scans yet comes back with `briefNichtGefunden` and reads as no data.
- `U`, a letter, nine digits and `DE` are Deutsche Post items without customer
  tracking, such as Warenpost International without tracking, whose barcode
  only sorts them ([Paketda](https://www.paketda.de/ausland/warenpost-international.php)).
  Deutsche Post does not scan them, so this endpoint answers them with no data,
  but they are DHL's when their S10 check digit holds: a parcel filed under DHL
  can then ask the post of the country it is looked up from. `UU` stays
  international mail, because Deutsche Post's offices abroad, DHL eCommerce's
  among them, issue it too.
- A Frankier-ID is the twenty-character identity of a letter franked with Deutsche
  Post's machine-readable postage, such as a stamp with a Matrixcode, and the
  number its basic letter tracking takes. It shows at most two letter-centre scans.
  Its last character is a CRC-4 check over the other nineteen, as the
  [DV-Freimachung specification](https://www.deutschepost.de/dam/jcr:41a5bcd7-24e1-4752-94da-2e6c1f934aea/dp-datamatrixcode-dv-freimachung_1.5.4.pdf)
  (6.2) defines it. This endpoint answers them, so an ID of `A0`, `A4` or `A5` and
  eighteen hexadecimal characters whose check holds is DHL's; no other carrier issues
  the shape. DHL's tracking page itself reads `A4` and `A5` as stamps with a Matrixcode.
  Other order marks are not claimed: the endpoint answers those of business mail,
  which open with `0`, as no DHL shipment.
- `0034043…` numbers are SSCCs. DHL Paket issues its own under GS1 company
  prefixes from `4043383` up, where its numbers fall. Manufacturers hold
  prefixes below and among them for their own SSCCs. A number under a prefix
  with a known manufacturer, or below `4043383`, only suggests DHL, as does a
  failing GS1 check digit. Under `4043464` a product sits in `40434640` while
  DHL Paket's parcels run under `40434647`, so only `40434640` is left out. No
  DHL rule claims `4043366`, a wholesaler's prefix seen on DB Schenker road
  shipments.
- Conrad Electronic's GS1 company prefix is `4016138`, as
  [Verified by GS1](https://www.gs1.org/services/verified-by-gs1) lists it, and DHL Paket answers
  the SSCCs on its parcels. `dhl-conrad-sscc` offers DHL first for an SSCC under it whose check
  digit holds, and recognition asks DHL about it. The prefix is the shipper's, not DHL's, so
  the rule stays low.
- Readers also type those SSCCs without their `00` application identifier.
  Eighteen digits in DHL Paket's own prefixes whose GS1 check digit holds are
  the same SSCC, so they are DHL's; the adapter asks DHL for the twenty-digit
  form and binds the answer to it.
- Twelve-digit parcel numbers are Identcodes, closed by Deutsche Post's check
  digit (weights 4 and 9 from the left, mod 10). FedEx, Japan Post, Sagawa and
  others also use twelve digits, so a passing check only adds DHL to the
  suggestions. `dhl-012-17-35` offers DHL first for those opening with 17 or 35: FedEx's check
  digit passes for some of them by chance, and FedEx has no numbers there. Recognition asks DHL about these through the direct session alone: DHL's
  explicit no-data answer is unknown, and a rejected session stays inconclusive rather than
  opening the browser. Of the other numbers it only suggests, recognition asks DHL about Conrad's
  SSCCs alone.
- Sessions are replaced at 100 minutes because DHL's edge stops answering a
  session about two hours old instead of rejecting it. Without the cap, the
  lookup that crosses that age waits out the 15-second timeout before renewing.
- Renewal stays inside `direct` rather than being its own step, so routine
  renewals don't show up as fallbacks in monitoring.
- Rate limits, server errors and payloads that don't match the requested number
  end the lookup. A browser would only hide a provider problem.
- DHL answers unknown numbers with explicit `sendungNichtGefunden` flags. An
  empty or unmatched `sendungen` array is a schema error, not "no data yet".
  An HTTP 404 or 410 is the route failing, inconclusive and never not found:
  while DHL's search was down, its own page met a "404 - Not Found" page on
  every search.
- A record with `shipmentSearchBackendError` and no scans is DHL's search failing behind
  the page, for parcels with scans too, so it is inconclusive whatever not-found flag it
  sets.
- The endpoint has no status codes: stages come from English or German wording,
  and the `istZugestellt` / `ruecksendung` flags outrank it. `ruecksendung` marks a
  shipment sent back, such as one DHL repacked after damage "auf dem Weg zum Absender",
  so its delivered scan is the delivery back to the sender and reads as returned.
  `istZugestellt` also marks an import DHL handed over to customs, with a
  letter telling the recipient how to clear it: that ends DHL's leg, not the delivery, so the
  parcel stays at customs until a scan delivers it. The German wording
  is DHL's own, not a translation of the English: a parcel being prepared for
  the delivery vehicle, "processed in the delivery base" in English, is in
  transit in both. Times are the same in both languages, and places are
  countries named in the lookup's language.
- A scan stored in one language takes the other's wording in place: at its
  instant, the same stage and the same place, a country in either language,
  identify it. Where DHL dates several such scans at one instant, as on a
  parcel's arrival abroad, what they say tells them apart
  ([identity.ts](identity.ts)).
- A forecast ("will be delivered tomorrow", "wird … zugestellt") keeps the
  progress fallback. Mapping it to `delivered` would announce a delivery that
  hasn't happened; mapping it to `registered` would undo real progress.
  A parcel soon ready at the outlet ("In Kürze in Filiale abholbereit",
  "Available for pickup shortly", or "Ready for pickup next business day"
  after a failed round) is in transit: the outlet's own scan says when it can
  be collected. The providers' shared rules read these lines the same way when
  they relay DHL.
- A receiving option the recipient booked ("Liefertag als Empfangsoption
  vorgemerkt", "The preferred day delivery on … was ordered", or a place, "A
  preferred location was designated as a reception option") is left out: it is a
  wish, not a movement, as Hermes Germany's booked delivery day is. The English line
  for a day names it, and DHL keeps the parcel until then, so the newest one is the expected
  delivery while DHL gives no window. The German one names none, so a German
  lookup with that line and no window reads the day from the English reply while
  the parcel is on its way; without it the expected delivery came and went with
  the reader's language. A pre-advice ("elektronisch angekündigt") dated
  after a scan that moved the parcel is left out too, and as the summary it gives way to the
  newest scan: it is a notice, and the stage must not move back. One dated
  first, or with the first move, stays registered.
- A redirect DHL refused ("Paketumleitung … storniert", the parcel goes to the
  home address) stays in the history as a notice with the stage of the scan
  before it: its "nicht … zugestellt" is not a delivery attempt. So does a Packstation
  as the address ("auf dem Weg zur Packstation"): DHL writes it beside the loading onto the
  delivery vehicle, and also on a redirect to a Packstation, which
  [can take another day](https://www.paketda.de/status-dhl-sendung-unterwegs-packstation.html).
  The parcel's new address ("Neue Zustellanschrift", "New delivery address stated"), the order for
  DHL's collection of the parcel and its message to the recipient are notices as well: DHL logs the
  first within minutes of the sender's announcement, before it has the parcel, and orders a
  collection both from the sender and to take an uncollected parcel out of a Packstation.
  The recipient's order for the delivery ("Der Empfänger hat Änderungen in der Zustellung
  beauftragt") is a notice too. DHL logs it in Germany beside its announcement, under the
  address's country, so it keeps Germany's clock: read on that country's, it came an hour
  after the announcement logged in the same second.
- A second acceptance after the parcel moved on is that move: the courier's pickup ("Die
  Sendung wurde abgeholt.") follows DHL taking the parcel out of the Packstation the sender
  posted it in.
- "Delivery not possible" is a failed attempt: it follows the loading onto the
  delivery vehicle, the parcel then waits at a retail outlet, and the partner
  posts' copies of the scan read it so. As the summary of a round whose newest scan
  starts the return ("The shipment is returned to the sender", "wird … zurückgesandt"),
  it gives way to that scan: the parcel is going back.
- A round that did not reach the parcel for DHL's own reasons ("wegen unerwarteter
  Umstände", "due to unexpected circumstances") is a delay in transit, not a failed
  attempt: nobody came to the door, and a new round follows the next working day.
  A parcel the Packstation did not take, or one left for the next round ("zurückgestellt",
  "postponed"), waits the same way. While it is the newest scan, that day (Monday to Saturday, after the scan's German day,
  without Germany's holidays) is the expected delivery: the window DHL planned for the
  missed round, which its reply can still carry, no longer stands. A later day DHL or the
  recipient names stays. DHL's summary over it, "Zustellversuch am nächsten Werktag", announces that round and
  heads a failed attempt at the door as well, so it takes the stage of the newest scan. After a failed attempt, a round DHL
  announces for the next working day ("We will try again on the next working day", or the summary "new delivery attempt the
  next working day") is the expected delivery too. Where a partner delivers abroad, that day is Monday to Friday, without the country's holidays where `workingDayAfter()` knows them.
- A return started or under way is an `exception` with `return_state` `under_way`, and one
  delivered to the sender is returned. DHL keeps scanning the parcel on its way back, in its
  parcel centres: the moves after the latest return start are the return under way too, and the
  parcel gets no delivery date. A round, a failed attempt or a delivery after the return ends it,
  as DHL can try the recipient again after announcing one. While DHL flags the shipment as sent
  back (`ruecksendung`), its round after the return start is the delivery to the sender, so it
  stays the return under way, as do a missed one and the wait at a branch, which are the sender's.
  DHL can date the missed door and the return it starts at one instant: the return comes second. A parcel left uncollected past its storage period ("Lagerfrist
  überschritten") goes back without a scan that says so, so under that flag its return starts
  there. A parcel that "cannot be delivered in the destination country" has not turned back by
  that scan alone, but it has once a scan at its origin's parcel centre comes with it or after it:
  the stop is then the return's start. DHL can date the two at one instant, and the scan at the
  origin then counts as the later one. A partner abroad can report a refusal by its day alone, at
  midnight, beside scans with clocks: it ends that day's round, so it comes after it and keeps its
  day alone.
- `fortschritt` is only the fallback for unmapped wording (`<= 1` means the
  parcel is still announced); the wording explains progress better.
- Timestamps carry an offset and are kept verbatim, except on scans DHL places
  in another country, its own or a partner post's. Those show that country's
  wall clock under Germany's offset, as the partners' copies of the same scans
  show, so they keep the wall clock alone and the country's zone dates them
  (`tracking.localClocks`). An offset other than Germany's stays as stated.
  DHL can list such a scan again without its place: a scan without a place between
  scans in one other country, or older than them on a parcel not bound there, keeps
  its wall clock too. So does a scan under Germany's offset that would come after the
  read, as an origin post's relayed export return can.
  For a China Post item (an S10 number ending in CN), DHL can relay China Post's steps in
  China without a place: its arrival at the parcel center of origin, export customs, the
  dispatch and flight booking, and the export return. Up to DHL's own arrival in Germany,
  such a row is read on Beijing's clock, as China Post's own scans confirm to the minute.
  Some histories DHL dates by the day alone: each row comes at midnight in Germany, and
  rows name their day ("Die Sendung wurde am <day> ausgeliefert.", in English "The item was
  posted on <day>."). When a row at midnight
  names its own day, every row at midnight keeps its day alone (`local_time` without a
  time), so no midnight scan is shown. DHL publishes no hour for them, registered letters
  among others, and a provider's copy has none either, so its own answer is not held back for one
  (`tracking.dateOnlyScans`).
  The delivery window (`zustellzeitfensterVon` to `…Bis`) keeps both clocks when
  they fall on one day; otherwise it is that day, or the days it spans. DHL leaves the window empty
  for letters and for parcels two people carry, and names their delivery in a scan: the day after
  "geht am … in die Zustellung" ("is expected to be delivered on …"), or the agreed slot
  ("für den Zeitraum … bis … avisiert"). The newest such scan is then the expected delivery.
  A window or a booked day ends with the round that missed the recipient on it, and while the parcel waits for
  collection: DHL's reply can go on carrying both.
- DHL can leave its summary and that summary's date behind the scans it goes on listing, as on a
  return, so the last update is the newest scan's when that is later.
  A summary "ready for collection" also gives way to a stop in the destination country or a scan
  at the origin's parcel centre dated at the summary's own instant.
- An import DHL stores for a surcharge ("Due to a surcharge, the shipment could not be delivered
  and is being stored") is at customs: its recipient has a customs fee to pay, and no round went
  out.
- A single unambiguous link to a known carrier portal in an arrival event (such
  as Swiss Post) becomes `delivery_carrier`; the host confirms the shipment
  through that carrier before switching. Lookalike hosts and userinfo URLs are
  ignored. The notice is then shown without the link, which DHL appends as
  `(Homepage / online shipment tracking: …)`, at times empty; a notice stored with
  it keeps its row. DHL Express's
  tracking page names DHL Express, which tracks its own
  waybills only, so it is not asked about DHL's number; DHL's tracker keeps the
  Express scans to the delivery.
- Without such a link, a `C` postal number, DHL Paket's international parcel,
  is proposed to the partner DHL's
  [country pages](https://www.dhl.de/de/privatkunden/pakete-versenden/weltweit-versenden/land/polen.html)
  name, which is not always the destination's post: PostNord in Finland and
  Meest in Ukraine, which deliver the parcels themselves, so their own records
  propose no post. DHL Express in Poland and Switzerland and Itella in
  Lithuania and Latvia do not look up DHL's number, so no one is asked there
  until the arrival scan links the partner. Nor is anyone asked for
  Italy, where the page names SDA but DHL's arrival scans link DHL Express, or for
  Bulgaria, where Speedy delivers and Bulgarian Posts does not know them.
- In the Netherlands, Spain and Portugal, the `C` parcel is proposed to DHL's own network there,
  [DHL eCommerce Netherlands](../dhl-ecommerce-nl/README.md) or
  [DHL eCommerce Spain](../dhl-ecommerce-es/README.md), from the announcement on. DHL Paket's
  tracker gets no scan of some of them and still says announced once the network has delivered
  them. The page names PostNL for the Netherlands, but DHL's arrival scans link its own network
  there. Correos and CTT deliver some in Spain and Portugal, and DHL's arrival scan then links
  them, which comes first. DHL eCommerce Poland holds DHL's parcels too, but it is not asked: each
  lookup of its history takes a browser and a challenge.
- Slovakia's partner is SPS, whose track-and-trace host the arrival scan links,
  not Slovakia's post. SPS's adapter takes only SPS's own references, so it is
  not asked about DHL's number either.
  Deutsche Post's letter-post items go to the destination's post.
- `zielland`, the destination country DHL names in the lookup's language, becomes
  `destination_country`, or `destination_country_name` when the name maps to no
  ISO code.
- DHL's page labels `panEmpfaenger` "Recipient:" and `zustellung.empfaenger`
  "Delivered to:". Without the recipient's postcode DHL names neither person nor
  address: who took the parcel is a word such as "Recipient".
- On the day of delivery the page shows the live map's hours
  (`liveTracking.timeframe`) instead of the planned window, so they come first.
- Links to dhl.com name DHL, except DHL's division pages and DHL eCommerce's
  regional pages: the network they mean depends on the country, so they name
  none.
- Not used: Deutsche Post's business tracking API — needs contractual
  credentials for data the recipient page exposes publicly.
- Not used: the Post & DHL app (`de.dhl.paket`). Its tracking tab is a web view
  of the same page, calling the same `/int-verfolgen/data` endpoints behind the
  same protection. Its native API clients serve signed-in accounts only.

## Limitations

- Shipments that need a postcode or shipping date on DHL's site, and numbers
  belonging to another DHL service, are explicit errors, not "not yet
  announced". A postcode request on a record with no "not found" flag carries the
  reason `parcel_found`: DHL holds the parcel, so recognition counts the number as
  known. A postcode DHL refuses ("Your input was incorrect", or an answer still
  asking for it) carries the reason `postcode_mismatch`. After repeated refusals
  DHL names the time it takes another, which becomes the error's retry delay.
  Another refusal stays an HTTP error. When DHL Paket says it holds no Paket
  shipment under the number, the inconclusive error carries the reason
  `portal_not_found`, so a consumer can tell DHL's answer from an outage.
- DHL's global tracking page answers DHL Paket numbers too: its `utapi` reply
  names the shipment's service `parcel-de` and lists the same scans as this
  endpoint, with the places this endpoint shows only for the recipient's
  postcode. It also lists the scans of a parcel this endpoint holds behind the
  recipient's postcode, a `C` postal number's included. It needs the browser
  verification the [DHL Express](../dhl-express/README.md) helper completes,
  and that helper takes Express numbers only, so the adapter does not ask it:
  such a parcel's history comes from universal providers.
- DHL gives no weight or dimensions.
- A ready parcel has a `pickup_point` only through the `point` step. The record the other steps read says
  no more than that it waits at an outlet or a Packstation. The postcode is the one the parcel is
  addressed to: for a parcel sent to a Packstation it is the Packstation's, not the recipient's home.
  The catalog names it as the carrier's `pickupInput`, asked once the parcel waits, since DHL shows
  a consumer nothing more with it before.

## Testing

`npm run test:carriers:live -- carriers/dhl` (no env vars)
checks that a synthetic number gets a clean no-data answer or a rejected session. With
`DHL_DEVTOOLS_WS_ENDPOINT` and the number of a public parcel in `DHL_TRACKING_NUMBER`, it also sends DHL's
page a wrong postcode, which DHL refuses in its own words only to a browser it accepts.
