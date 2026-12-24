# FedEx International Connect

FedEx International Connect (FIC) is FedEx's economy cross-border service, which grew out of P2P
Mailing: P2P's TrakPak tracker forwarded to FIC's, so P2P Mailing and TrakPak are aliases. It carries a parcel from its hubs in Europe or the United States abroad and hands it to a
partner carrier, usually the destination's post, which delivers it under its own number. FedEx
International Connect Plus is a different service on FedEx Express's network, tracked by FedEx with
FedEx's numbers. P2P traded as FedEx Cross Border before the service became FIC, and universal
providers still list TrakPak under that name, so FedEx Cross Border is an alias too. The adapter
reads FIC's tracker.

## How it works

1. `direct`: `GET https://fictracking.fedex.com/?MyFICNumber={number}` answers with an HTML page
   and no challenge, cookie or session.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

Recognition makes the same request.

- The tracker also looks up a partner's number or a shipper's reference. The adapter asks for an
  FIC tracking number, and reads only a page whose heading and "FIC Tracking Number" are the whole
  number asked. It also asks for a partner post's number in the UPU layout, such as Royal Mail's,
  which a parcel is often filed under while a universal provider names FIC: it reads only the FIC
  parcel whose "Tracking Number" is that whole number. A shipper's reference is not asked.
  Recognition asks only about FIC's own numbers.
- The tracker says it has no record of an unknown or expired number, read as not found. Records
  last about a year. Any other page is a schema failure.

## Notes

- The map stages each event code with the wordings recorded in [statuses.json](statuses.json).
  Code 218 is the shipper's side and names the shipper: "EXPECTED FROM" it is a label, "DEPARTED"
  it is FedEx collecting the parcel.
- Code 204, "ARRIVED IN COUNTRY / NON EU PRESENTED TO CUSTOMS", is customs. A parcel sent from one
  country of the European Union to another has none to pass, so there it is transit: the number says
  where the parcel comes from and the page where it goes. A scan outside the Union, as at the British
  hub, keeps it customs.
- Scans give a wall clock and no zone. FIC's own scans are on the clock of the hub that made them.
  They stay in `local_time`, and Node lookups date them on the zone of their place or leg.
  The rows from Canada Post's customs facility ("CANADA POST CORPORATION FACILITY, TORONTO-A") are in UTC:
  providers listed them before Toronto's clock reached them, and Canada Post's own scans agree with them only in UTC.
  `ARRIVAL AT DESTINATION HUB` is posted ahead of the flight, eighteen minutes before Montreal's clock
  on one parcel, so it keeps its place's clock up to half an hour after the read. Other rows keep the
  shared limit of five minutes, beyond which the zone is taken for a wrong one.
- From `RECEIVED BY PARTNER CARRIER` on, the scans without a place are the partner's, on its clock.
  The British hub's London time put a Dutch post's scans for Hungary an hour late, so they are read
  in the destination's zone when it keeps one clock, and otherwise stay local. Node lookups then read
  `CUSTOMS CLEARED` after `DEPARTED TO DESTINATION COUNTRY` as the parcel's arrival, so the rows from
  it on take the destination's main clock rather than the US hub's, which put a delivery in Australia
  after the read.
- The "View More Tracking" button opens the partner's tracker for the number the page gives as the
  parcel's tracking number. When the catalog lists that site as the partner's own, as Royal Mail's,
  USPS's or Canada Post's, the two become `delivery_carrier` and `delivery_tracking_number`. A button to
  PostNord's DirectLink, which carries a post's number for many destinations, names none, so that
  number is only the parcel's `international_tracking_number`.
- The page has no sender field: `sender_name` is the shipper that `EXPECTED FROM` and `DEPARTED` name
  under code 218, and none when they say `CLIENT`. The destination country, service and weight are
  read. The shipper's reference and the partner's local number, whose carrier the page doesn't name,
  are not.

## Limitations

- No recipient, signature or expected delivery.

## Numbers

An FIC tracking number is three letters naming the shipper, four digits, the country the shipper
sends from and eleven digits. FIC's tracker labels it "FIC Tracking Number", and archived lookups
there show it behind many shippers' letters. Starlinks Global labels its parcels the same way, and
neither tracker knows the other's, so the rule is low-confidence and puts FIC first. Recognition
asks both trackers, FIC's first.

## Links

A link to the tracker with `MyFICNumber` opens one parcel.

## Testing

`npm run test:carriers:live -- carriers/fedex-international-connect`, with
`FEDEX_INTERNATIONAL_CONNECT_TRACKING_NUMBER` and optionally
`FEDEX_INTERNATIONAL_CONNECT_UNKNOWN_NUMBER` set outside the repository.
