# Xinshu Logistics

Tracks shipments of Xinshu Logistics (新树物流, XS Express, 深圳市新树国际物流科技有限公司), a Shenzhen
cross-border forwarder whose site is xs-exp.com and whose US line hands parcels to USPS or SwiftX,
on its own tenant of the Hualei (华磊) forwarder platform. The client is shared with
[GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host, its
clocks and its status map.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `tms.xs-exp.com:8082` ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only. No account, key, cookie, CAPTCHA or browser is needed. The
tenant serves no tracking page any more: `trackIndex.htm` answers 404, though the waybill button
on xs-exp.com still links it. The interface's no-row answer is therefore the not-found, for an
order without scans too.

## Notes

- The line's own numbers are XSECN, digits and YQ. On the US line USPS's number takes the record's
  tracking number, without a channel name. It is named only when USPS's rule claims the number
  whole.
- The rows the tracker copies from USPS come to the minute on the facility's clock and keep it as
  a wall clock; the line's own rows come to the second on the platform's Beijing clock. This is
  Kun Express's reading ([kun-express/parser.ts](../kun-express/parser.ts)).
- SwiftX delivers some parcels of the US line. The scans copied from its hubs come to the second on
  the hub's clock, minutes before the platform writes them, and its label on -07:00, seconds after
  the record of the order's data, as at [Benben](../benben/README.md).
- USPS's copies end with their place in full, while the place field can hold the town alone: the
  wording ends where the place starts, and the place keeps its state and its ZIP code.
- The line's own rows lead with the country's name (`China,Departed from sorting center`), which
  goes.
- Its line to Europe adds a partner's rows without kind codes, on the same clocks: to the second
  on Beijing's, to the minute as wall clocks. A row that ends with its sorting centre has it as the
  place too and keeps the whole sentence, which says nothing without it. The partner writes most
  rows twice, once after its kind of event (`InTransit, `), which goes, so the two are one row, as
  at [SZST](../szst/README.md).
- A provider can name the carrier XD Express, the name of a Melbourne courier, for this carrier's
  parcels.
- Some records are scripts: all their rows, the delivery among them, were written in one second and
  span days. The two public ones have the same steps, most of them at the same intervals to the
  second. Such a record shows no scan; its rows are given as planned steps. Rows written together
  without a delivery stay, since the tracker can copy real scans late.
- The record's product name is the service name and its destination the destination country.

## Limitations

USPS's rows keep their wall clock without an instant. No delivery estimate or weight.

## Numbers

The sample comes from a tracking directory's Xin Shu Logistics page. `XSECN`, ten digits and `YQ`
is the line's own layout, so the rule claims it with high confidence.

## Links

The tracker's `trackIndex.htm` answers 404, so the catalog gives no tracking link. An old link to
`trackIndex.htm?documentCode=` still reads as the number. The help link is the site's contact page.

## Testing

`XS_EXPRESS_TRACKING_NUMBER=… npm run test:carriers:live -- carriers/xs-express`, with the number
set outside the repository. The unknown-number case asks for a string in no shape the tracker
issues, or `XS_EXPRESS_UNKNOWN_NUMBER` when set.
