# SkyWorld Air Cargo

SkyWorld Air Cargo is a Miami company that moves air cargo between the Americas and the rest of the world on partner
airlines, with its own warehouse, and holds an FAA Part 135 air carrier certificate. ParcelsApp lists it as SkyWorld
Air Cargo, with its site, www.skyworldaircargo.com.

## How it works

1. `direct`: `POST https://www.skyworldaircargo.com/x.aspx/GetTrackingAWB` with `{"awb":"<prefix>-<serial>"}`, the
   ASP.NET page method the two tracking boxes on its home page call, with no key, cookie or CAPTCHA. The site now
   answers over HTTPS only: its plain HTTP address answers 404.
2. `retry`: one more lookup when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- The method answers `{"d": ...}`: an HTML table of the waybill's checkpoints, newest first, or, for a waybill the
  cargo system holds nothing under, the service's exception "Index was out of range". That exception is read as not
  found; any other exception is a failing tracker.
- The table does not name the waybill. A table without rows is read as no history, not as the waybill.
- Rows keep the table's order rather than being sorted, since each station's date is its own wall clock and the
  stations of one waybill sit in different zones. Times carry no zone, so they are kept as wall clocks.
- Checkpoints are staged by their name. A departure's comment ends with the pieces and their weight in kilos, `1 74.0 K`,
  which gives `weight_kg`; the Weight column has no unit and is not read. Flights, pieces and the rest of the comment
  are not kept.

## Limitations

- The only public waybill is the home page's example, a 2013 shipment that was booked and departed Miami. Other
  checkpoint names are staged by the shared wording rules.
- No delivery estimate, and the page does not take a waybill from its address, so there is no tracking link.

## Numbers

The tracking box takes an air waybill: a three-digit airline prefix and an eight-digit serial ending in its first seven
digits' remainder by seven, written with or without a hyphen. SkyWorld books cargo on several airlines' prefixes, so
the adapter takes any prefix and the tracker needs it. The shape is every airline's, so there is no detection rule:
parcels reach the carrier by an explicit carrier or a universal provider's carrier name.

## Testing

Set `SKYWORLD_AIR_CARGO_TRACKING_NUMBER` (and `SKYWORLD_AIR_CARGO_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/skyworld-air-cargo`.
