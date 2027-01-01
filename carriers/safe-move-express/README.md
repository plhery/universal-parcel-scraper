# Safe Move Express

Safe Move Express (SMXpress, SMX, smxcc.com) is a Dubai courier with offices in Sri Lanka and
Bangladesh. It is tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `POST https://api.smxcc.com/SMECService.svc/TrackDetails` with the waybill
   (`TrackingNos`) and the guest account the page's script sends for every visitor. It needs no
   cookie, token or browser.
2. `retry`: a lookup that fails to reach the service, or hangs, runs once more within the budget.
   The first try gets half of the budget.

- The service has other operations, some of which create waybills. The adapter calls the tracking
  lookup only.
- The JSON reply has one entry with the scans newest first. For a waybill Safe Move Express does not
  hold, every field of the entry is empty, which the page reports as not found.
- The entry must carry the number asked.
- Recognition makes the same request.

## Notes

- Each scan's `Transdate` and `TransTime` carry no zone, so the clocks stay `local_time`, and a
  lookup dates them by their place ([clocks](../../places/README.md#clocks)). "DELIVERY HUB" and
  "Consignee's Address" are no places: they are left out, and those scans take the clock of the leg
  the parcel was on.
- A scan's description is its `Remarks`, and its `Status` stages it. The codes are those of
  [C3X](../c3x/README.md), another Dubai courier. The shipment's details can reach the courier after
  the parcel did, so they do not take a parcel that has moved back to registered.
- "Final-mile pickup" is a scan at the facility, before the parcel is weighed and leaves it. It is
  transit, not the delivery round.
- The recipient's name, the sender's name and who took the parcel are kept. The weight, which comes
  without a unit, the pieces, the pickup day and the origin are not read.

## Limitations

- No ETA, service or delivery instant with a zone.

## Numbers

The waybill seen on a parcel to Sri Lanka is `LK` and six digits. GLS Track IDs are eight
characters too, so the rule is low-confidence, and outside the courier's countries recognition asks
Safe Move Express only when the others do not know the number (`servedCountriesOnly`). A reader who
chooses the courier can track its other waybills: the lookup takes any number.

## Links

The page's own links, `https://smxcc.com/tracking?track_id=<waybill>`, look the parcel up through a
relay that is gone and show nothing, so there is no tracking link. A pasted one still names the
courier and the waybill.

## Testing

`npm run test:carriers:live -- carriers/safe-move-express`, with `SAFE_MOVE_TRACKING_NUMBER` set
outside the repository.
