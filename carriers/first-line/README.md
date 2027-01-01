# FIRST LINE

Tracks waybills of FIRST LINE (壹号专线, 深圳市壹号专线供应链有限公司), a Shenzhen forwarder of
the 1ST group (一代国际集团, 1st56.com), on its own tracker at firstline56.com. The group's
forwarders print 1ST waybills; the group's tracking page is offline and links to 17TRACK, and
FIRST LINE's tracker answers many of them.

## How it works

1. `direct`: one GET to `track.php`, which opens the session (`PHPSESSID` and `tokenc`
   cookies) and holds the lookup's address in its script, signed for that session
   (`query.php?meter=track_query&nonce=…&timestamp=…&sign=…`). Then one POST of
   `track_number=<number>` to that address with both cookies, as the page's script sends it.
2. `retry`: the same pair once more, in a new session, after a request fails to reach the
   tracker or hangs, and up to twice more after the tracker says it does not know the waybill.

The tracker answers plain HTTP only. No account, key, CAPTCHA or browser is needed.

## Notes

- The reply is `ok{FGF}` and an HTML list: a header row with the number and its newest scan,
  then each scan as a clock, a place and the wording, six non-breaking spaces apart. A waybill
  the tracker does not know says 未找到此单号信息 instead. Another of the group's forwarders can
  hold it, so that answer is inconclusive, with the reason `portal_not_found`. The tracker also
  gives it on some lookups of a waybill it holds, often in transit, and lists the scans on
  another, so the answer stands only after three lookups in new sessions. A lookup without
  the session cookies, or with a spent signature, answers `error{FGF}` and 身份验证失败, which says
  nothing about the waybill.
- Scan times are wall clocks without an offset, each on its facility's clock: Shenzhen's, Hong
  Kong's, then the destination's, where the delivering partner's scans are relayed. Rows in
  China and Hong Kong, and the shipper's order data ("Forecast has been received"), which names
  no place, are dated on Beijing's clock: 17TRACK's copies have those instants to the second. So are
  the line's own warehouse's rows, whose place the tracker writes as "company" and the adapter leaves out.
  The destination's rows stay wall clocks. Rows keep the tracker's order. A row is held back
  only when it is after the lookup on China's clock, the latest of them.
- The forwarder's own rows are mapped in [statuses.json](statuses.json), with the delivering
  partners' rows seen on it, such as UniUni's, GOFO's and USPS's; others go to the shared
  wording rules. GOFO's delivery names where it left the parcel, so it is read by its
  form rather than whole. Where a partner's delivery says it left the parcel, "Door/Yard" or "Parcel
  Locker", is the delivery note. Hermes's "Received at local depot" at the place "Paketshop" is the parcel
  shop taking the parcel in, ready for pickup: the adapter gives the row the code `PAKETSHOP`. A provider can name the line "1ST"; the rows it relays take the
  same map.
- USPS's "Returned to Sender" starts the way back to the sender: it and the movements after it
  are the return under way, an `exception`, and the delivery is the sender's, `returned`, as USPS's
  own answer reads them. The shared rules' reading of a return starts no way back.
- A relayed USPS round, "Out for Delivery, Expected Delivery by 9:00pm" or "Between" two clocks,
  gives the expected delivery on its wall clock's day while the parcel is on it: the day for
  "by", as USPS's own estimate is read, and the slot for "Between".
- The site answers a visitor sending many requests with HTTP 403 and 服务器繁忙 ("server busy"),
  which is read as rate limited.

## Limitations

The tracker names no delivery partner, last-mile number or destination country, and its header's
"system number" (系统单号) is the platform's own key. A place's
postcode is a part of its own after the town ("SAMPLE TOWN FL, 00000"); GOFO's town and state said
again after its hub's, and the state USPS's offices repeat after their ZIP, are dropped. So
is "LC", its own centre's code after Liège's airport, which reads as Saint Lucia, and the bare number
of one of La Poste's sites, which names no town.

It does not know every 1ST waybill: it answers 1ST04, 1ST06 and 1ST09 waybills but few 1ST18 ones,
which are [3PE Express](../3pe-express/README.md)'s and which 3PE's tracker answers. No other public
tracker of the group helps: the group's own query at `1st56.com/group/tracking/` is gone (HTTP 404),
摆渡一下's at ferryboatlogistics.com is the same software as FIRST LINE's without the signature,
and 一代国际's at 1st168.com needs an account. FIRST LINE's
API page names its ITDIDA platform: `GET f1.itdida.com/itdida-api/queryTracks?no=` answers
the waybills that tenant holds, as `1st.itdida.com` does the group's, without a key, but
neither knows every waybill the tracker answers, so the adapter keeps the tracker.

## Numbers

The group's waybills are 1ST and eleven digits. The prefix is the group's name, so the rule has
high confidence, except for 1ST18, which is 3PE Express's series and where FIRST LINE is a low
candidate. A number the tracker does not know may belong to another of the group's forwarders, or to
[Weixu International Logistics](../weixu-international/README.md), whose own tracker answers
waybills of the same layout.

## Links

The home page's search box opens `track.php?number={number}`, which puts the waybill in the
tracking page's field and looks it up on load, so tracking links open that address. The site
serves plain HTTP only, and so do its links.

## Testing

`npm run test:carriers:live -- carriers/first-line`, with `FIRST_LINE_TRACKING_NUMBER` and
optionally `FIRST_LINE_UNKNOWN_NUMBER` set outside the repository.
