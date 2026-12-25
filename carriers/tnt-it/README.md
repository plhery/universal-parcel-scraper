# TNT Italy

TNT Italy is TNT's national courier network in Italy, run by TNT Global Express, now part of
FedEx. Its waybills, the lettere di vettura, cover parcels sent within Italy; TNT's international
consignments belong to [TNT](../tnt/README.md). Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `POST https://www.tnt.it/tracking/getTrackXML.html` with the form body
   `wt=1&consigNos={number}`, as the tracking page sends it. It needs no cookie, token or
   browser. The XML reply lists every shipment that carried the waybill, each with its scans
   newest first.
2. `retry`: the same request once more after the first failed to reach tnt.it or timed out,
   with the rest of the budget.

- An unknown waybill is error `00015`, "Nessun dato rientra nei criteri di scelta", which the
  page reports as not found. A 404 or a redirect is a moved route.
- A shipment FedEx carries is error `40000`, for which the page links to fedex.com. That answer
  is inconclusive.
- Akamai sits in front of the site. Its Access Denied page is a challenge, with HTTP 403 or 200.
- The reply must list a shipment under the waybill asked.
- Recognition makes the same request.

## Notes

- A scan's date and time are a depot's wall clock to the minute, without a zone and with the day
  and month's leading zeros dropped. Every scan is at a depot of the Italian network, so they are
  read in Europe/Rome time. The delivered time is the delivery's own clock, to the second.
- Waybills are reused. The reply lists every shipment under the number, and the one with the most
  recent scan is the parcel.
- A scan's depot is its location only where the reply marks it for display, as the page does. A
  parcel left at a FedEx Location has no depot until the courier collects it, and a transit scan's
  "NETWORK TNT" names the whole network, so it is no place.
- A courier's collection has no scan of its own. The origin depot's departure (`07`) right
  after the booking is the acceptance; after a drop-off at a FedEx Location it is in transit.
- The due date is the expected delivery while the parcel is on its way and the day has not passed,
  as on the page. Only some replies have one. A "10:00 Express" is due by that hour; the 19:00 the page adds to
  every other service is the end of the working day and is left out.
- A parcel held for collection waits at the depot of its scan, or at the FedEx point the reply names.
- Code `65` is a delay at the destination depot, not a delivery attempt, so it stays in transit.
- Code `13` announces a delivery the recipient agreed, which is a note, or finds the recipient closed for holidays,
  which is a failed attempt: its wording tells which.
- The recipient's name, address and country, the destination, are kept, and the sender's name and the signatory of a delivered parcel. The sender's
  address and reference, the parcel count and the weights, which have no unit, are not.
- tnt.com's tracker refuses a national waybill and points to tnt.it.

## Limitations

- A parcel released from storage under a new waybill is not followed to that waybill.
- The tracker also takes a parcel's 15-digit reference (NCOL), which the adapter does not: the
  reply names only the waybill, so it cannot show that the parcel is the one asked.
- Older shipments drop out of the tracker, which then answers `00015` as for an unknown waybill.
- While the tracker is down, as in its night maintenance, the lookup answers HTTP 200 with an empty
  body for every waybill, the official page included; that is an indeterminate failure, not a
  changed reply. Late in the maintenance window it can send a body that is not the tracking XML;
  the schema error names only that body's first tag, or says it is text, so the reply can be told
  apart without keeping it.

## Numbers

A national waybill is two identifying letters and eight digits, as the tracking page and TNT's
tracking guide give it. Labels add a check digit after a dash, which the guide says to leave out.
tnt.it publishes no list of branch letters, so `tnt-it-1` offers any two letters and eight digits
as a low-confidence candidate and recognition asks the tracker. DHL eCommerce Spain, Swiss Post
Cargo, Prompt Xpress and GLS Italy numbers share that shape. Normalization drops the dash, which leaves a
GLS Italy shape, so `tnt-it-check` offers TNT Italy first only when the check digit is typed after
a dash, and the adapter and the tracking link drop the check digit. TNT does not publish how it is
computed. The samples and their sources are in
[`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/tnt-it`, with `TNT_IT_TRACKING_NUMBER` and optionally
`TNT_IT_UNKNOWN_NUMBER` set outside the repository.
