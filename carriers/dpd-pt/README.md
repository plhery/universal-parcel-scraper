# DPD Portugal

DPD Portugal is DPDgroup's network in Portugal, formed from Chronopost Portugal and SEUR
Portugal. It runs its own tracker on `tracking.dpd.pt`, apart from the `dpd.com` and
`dpdgroup.com` pages that the other `dpd-*` entries read. Tracked through that tracker's page.

## How it works

1. `direct`: one `GET https://tracking.dpd.pt/pt?reference={number}`, the address the page's
   search form sends the browser to; the root and the older `/track-and-trace?reference=` address
   redirect there. It needs no cookie, token or browser. The server-rendered page in Portuguese names the
   reference asked and lists the parcel's scans, newest first, with a code, a day, a time, a
   wording, a comment and a map link.
2. `retry`: one more try when the request fails to reach DPD Portugal or hangs. The first try
   gets half of the budget.
3. `trawl`: the same page through TRAWL after a bot check, as [Browser recovery](#browser-recovery) describes.
4. `group`: a number from one of DPD Portugal's own depots that the page does not know is asked
   of DPD's group-wide guest service, the one [dpd](../dpd/README.md) reads, which holds a parcel
   from its order on, before DPD Portugal's first scan. Its not-found leaves the page's answer.

- The page's heading must name the number asked, with or without a colon after its label.
- An unknown number gets the page's notice that it found no results for it, worded in English
  or in Portuguese: not found. A
  reference the page holds no scans for gets an empty table without that notice, which is no
  history. A 404 or a redirect says nothing about the parcel.
- A page without the tracker's heading is a bot check when it looks like one, otherwise a
  changed page.
- Recognition makes the same request, then asks the group service about an order from DPD
  Portugal's own depots that the page does not show yet, as `group` does: DPD's group
  recognition leaves a parcel placed in Portugal to this unit, so without it nobody would
  confirm such an order before DPD Portugal's first scan. The tracker knows only parcels in DPD
  Portugal's network: current parcels of other DPD networks are unknown to it.
- DPD Portugal promotes the group's myDPD app, whose guest service in [dpd](../dpd/README.md)
  answers current DPD Portugal parcels with Portugal as the country, but only with a few
  milestones and nothing for older parcels. The page is read first, and the guest service only
  for an order the page does not show yet.

## Notes

- A number typed with the label's check character is looked up by its fourteen digits, as in
  [dpd](../dpd/README.md); a character that does not match is refused as a typo. The tracker
  itself answers a wrong character with its not-found notice.
- Times have no zone, and DPD Portugal also delivers on the Azores, so the scans in Portugal stay
  wall clocks, which their place dates. Hub scans abroad are on Lisbon's clock and gain that instant
  (`time_zone_basis: carrier`): DPD Germany's and DPD Belgium's own records of the same scans, whose
  offsets are stated, come at the same minute read so, and an hour off on the hub's clock.
- The codes are mapped in [status.ts](status.ts). A courier's collection accepts the parcel
  unless an earlier scan already moved it, as at the pickup point where the sender dropped it.
  The point's hand-over to DPD (012) does the same when the tracker lists no drop-off before it.
  Once a return to the sender is ordered (424) or reported (611), the scans on the way back are
  exceptions, a return under way, and the proof of delivery is the delivery back to the sender,
  so the parcel is returned. The report alone, with no later scan
  moving the parcel, is returned; with later scans it is the return under way. A proof of
  delivery that later scans take back, as the parcel back at the depot to go out again, out for
  delivery or a missed attempt, keeps the stage of the scan before it. Messages to the recipient and requests for a new delivery
  or address keep the stage of the scan before them. The expected delivery day row (714) names
  no day: its date and time are when DPD set one, and its comment holds at most a country code.
  It is left out, since as a step it would show a day the parcel was not due.
- The comment column mixes the receiver's name, delivery windows, a failed attempt's reason, depot
  numbers, country codes, pickup point codes and references. A failed attempt's reason in words, such
  as `FALTA NR PORTA`, follows the scan's wording in brackets. The name the pickup point's own scan gives is
  kept, as the pickup point of a parcel that waits there or was collected there, and the
  hour the delivery-day message (706) gives the recipient, as the expected delivery window on
  that message's day. It holds while only the van's scans and other messages follow it that
  day; a failed attempt, a return to the depot or a later scan day ends it. Before it, the
  interactive message (700) sent in the evening after the depot scan names the expected day. That
  day holds while only messages, depot scans up to it and its own round follow; a round on another
  day, a failed attempt or a request from the recipient ends it. The name on the
  proof of delivery that delivered the parcel is its signatory; a return's to the sender, or
  one that later scans take back, gives none. A locker there is where the parcel was left, and a
  country's code, as on depot scans, is dropped.
- The driver who hands a parcel to its pickup point can leave a proof of delivery too, minutes after
  the point's own scan and under the point's name. The parcel still waits there: that proof keeps
  the point's stage, and the collection's own is the delivery.
- The page only names the pickup point. Its address comes from the list of Pickup shops and lockers
  that DPD Portugal's web service gives online shops without a key
  (`GET https://webservices.chronopost.pt:7554/PUDOPoints/rest/PUDOPoints/Country/PT`,
  [points.ts](points.ts)), under the same name. A name several points share gets no address. The
  list's week for the point is `pickup_hours` while the parcel waits there. The code on the courier's scan at the point is usually the courier's, not the point's, so it does not
  find it. The list has the whole country and takes ten seconds: it is read when a parcel first
  names a point, then kept a day for the process, and an answer that runs out of time goes without
  the address while the list loads for the next one. A list that could not be read is not asked
  again for ten minutes. The server leaves out its certificate's intermediate, which the adapter
  trusts itself. Recognition does not ask for it.
- The map links give coordinates. On a depot's scan, and on the round's, scanned as the courier
  loads the van, they are the depot's: [depots.ts](depots.ts) names its town, read off the map
  those links open, and the scan takes that town and point. On a delivery, a failed attempt or a
  hand-over to a pickup point they are the recipient's address or the point's, so they are never
  read. A depot abroad has no link and its comment gives a country, in two letters or as the
  number DPD's labels use. The proof of delivery image is not read.
- A failed attempt's `AP…` comment is the number of the card left at the door, a collection's
  the sender's order, and the one beside a return (611) the new parcel that goes back to the
  sender: none is a number of this parcel.

## Limitations

- A depot missing from the table has no place. No weight, sender or service, and no delivery estimate before DPD's first message to
  the recipient.
- Older parcels drop out of the tracker, which then gives its not-found notice for them.

## Numbers

Parcels carry DPD's fourteen-digit parcel number, which labels and shipping messages may follow
with a check character. Archived lookups on the tracker and complaints answered by DPD Portugal
show both forms. Every DPD network issues the same layout and the other DPD entries suggest it
with low rules. The first four digits are the sending depot: DPD's routing depot table gives
Portugal 0955 to 0979, and the tracker's archived lookups and Portuguese complaints add 0980
to 0988, which no other network uses. A preferred low rule puts DPD Portugal first for those
depots. Its tracker also answers parcels from other depots, which DPD Portugal delivers too, so
a plain low rule offers it for every DPD number. That rule keeps DPD Portugal to lookups from
Portugal (`servedCountryLookupsOnly`): every parcel it has known from another depot was looked up
there, and elsewhere such numbers are other networks' parcels, which myDPD hands over. A provider
naming DPD Portugal still asks it. Its recognition rank is below the other DPD networks', so for
fourteen digits from another depot it is among the first carriers asked only in a lookup from
Portugal. DPD Poland's preferred rule still lists DPD Poland first for numbers starting with 13,
a range DPD Portugal issues too.

## Links

The tracker reads the number from `reference` on `tracking.dpd.pt/pt`, so
`/pt?reference={number}` opens one parcel; `/?reference={number}` and
`/track-and-trace?reference={number}` redirect there. DPD's Portuguese pages build the same address on
`dpd.pt`, which forwards to the tracker, and archived lookups also use the English page
`/en/getting-parcel/track-trace`.

## Browser recovery

When the direct lookup returns a bot check, configured TRAWL opens the same parcel page and
uses the same parser. Rate limits, definite answers and changed pages do not start a browser.
Recognition stays on direct HTTP. Set `FLARESOLVERR_URL` to enable recovery in the live tracking check.

## Testing

`npm run test:carriers:live -- carriers/dpd-pt`, with `DPD_PT_TRACKING_NUMBER` and optionally
`DPD_PT_UNKNOWN_NUMBER` set outside the repository.
