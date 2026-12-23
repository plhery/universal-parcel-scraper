# Trunkrs

Trunkrs delivers web shops' parcels the same or the next day in the Netherlands, Brussels and
Flanders. Tracked through the lookup its tracking page makes, with the delivery postcode.

## How it works

1. `direct`: one `GET https://api.trunkrs.app/v2/tracing/details`, as `parcel.trunkrs.nl` makes it,
   with the number and the postcode as HTTP Basic credentials. It needs no cookie, session, key or
   browser. The JSON reply is the shipment.
2. `retry`: the same request once more, when the first did not reach Trunkrs or hung.

- Every lookup needs the postcode, but a parcel can be added without one. Without it the adapter
  makes no request and reports `input_required`, and enabled universal providers answer instead. The
  postcode goes in capitals without spaces, as the page's address has it.
- An unknown number, a wrong postcode and a parcel Trunkrs no longer shows get the same 401. That
  answer does not show the parcel is missing, so it is `indeterminate` (`portal_not_found`) and
  enabled universal providers can still answer.
- A web page in place of the JSON is a block, whatever its status.
- The shipment must bear the number asked.
- There is no recognition, since every lookup needs the postcode.

## Notes

- `stateHistory` is the history, `deliveryAttempts` its delivery rows and `currentState` its last
  state. They overlap, a few milliseconds apart, so a state repeated within a minute is one scan. Some
  replies have no `stateHistory`; the other two stand in for it.
- The states and the reasons of a missed delivery come from the tracking page's script. A scan's code
  is its state, with the reason after a colon when a parcel was not delivered, and its words are the
  page's English ones.
- A missed delivery is a failed attempt when the driver tried the address or no reason is given. When the
  round ended, was delayed or never held the parcel, it stays in transit; refused, damaged, oversized or
  missing, it is an exception.
- A postponed delivery, a changed address and a correction by the staff leave the parcel at the stage of
  the scan before.
- `timeSlot` gives the expected delivery: `from` and `to` are the planned slot, then the driver's own
  window. The day of a missed round is dropped until Trunkrs plans another.
- The sender's name, the recipient's name and address and the neighbour who took the parcel are kept.
- The staff's sorting notes (`auditLogs`), the driver's route and position, the coordinates and the note
  the recipient left for the driver, which can hold a door code, are not.

## Limitations

- No scan locations and no weight.
- The tracker also opens a parcel by the shop's own order reference. Such a reference names no parcel by
  itself, so the adapter takes Trunkrs numbers only.

## Numbers

Trunkrs numbers have nine digits, those seen starting with 4. Trunkrs does not document the
layout, and nine digits are shared with TNT and other carriers, so no rule claims it: the parcel's link
or the chosen carrier names Trunkrs. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

Notifications link to `parcel.trunkrs.nl/{number}/{postcode}`, which opens the parcel, and the catalog
links there when the postcode is known. `parcel.trunkrs.nl/barcode/{number}` opens the form with the number
filled in. A pasted link gives the number, and the postcode when it holds one.

## Testing

`npm run test:carriers:live -- carriers/trunkrs`, with `TRUNKRS_POSTCODE` and
`TRUNKRS_TRACKING_NUMBER` or `TRUNKRS_UNKNOWN_NUMBER` set outside the repository.
