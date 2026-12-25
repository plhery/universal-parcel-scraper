# accuFRATE

Select accuFRATE to read an LTL shipment it booked from its guest tracker at app.accufrate.com.
The tracker takes accuFRATE's BOL number, the LTL carrier's PRO or a white-glove number, and
shows the LTL carrier's Travel History.

## How it works

1. `direct`: asks `common/trackShipment.aspx?trackNo=<number>`, which redirects to the same page
   with a token added. The adapter follows that redirect only to the same page for the same
   number, then reads the server-rendered page. No cookie or session is needed.

## Notes

- The page names the consignee, the result's `receiver_name`, and the destination's town, state and
  ZIP, its `receiver_address`; the state gives the country. The origin is not read. The fixtures hold
  a placeholder for the consignee.
- Clocks have no zone and the page does not say whose they are, so they are kept as wall
  clocks.
- A row at 12:00 AM is a step dated by its day alone, as the delivery usually is. It is kept as
  a day and goes above the timed rows of that day at an earlier stage, since the page lists it
  below them.
- The page names the LTL carrier: "XPO Logistics" (Con-way's PROs, which accuFRATE files under
  CONWAY), "Estes" and "R & L" are the names seen. Those and the other US LTL carriers the
  catalog tracks by PRO become `delivery_carrier`, with the PRO as `delivery_tracking_number`.
  Any other name gives no hand-off.
- Estes PROs printed with a dash come back without it. The tracker answers either form; the
  adapter sends the number without the dash and accepts the reply when its BOL, PRO or
  white-glove number is the number asked.
- Only the exact "cannot be found" notice is a missing shipment. A redirect elsewhere, HTTP 404
  or 410, a browser check and any other page keep their own failure kinds.

## Limitations

- A BOL is a short counter and a PRO belongs to the LTL carrier, so no detection rule or
  recognition offers accuFRATE. Its tracking links and explicit selection reach it.
- The LTL carriers' own trackers no longer hold the older public samples, so their histories
  could not be compared with accuFRATE's, nor its clocks placed in a zone.
- No white-glove shipment has been seen.

## Testing

`npm run test:carriers:live -- carriers/accufrate`
