# Fixtures

`delivered.json` rebuilds a reply of MyDPD's public track endpoint at mydpd.dpd.gr in the shape the live
tracker page received: the barcode, the oldest-first scans with their operation code, English wording,
offset clock, place and comments, the partner mappings and the shipment's phase. Places take the
site-code form DPD Greece's older tracker showed. The waybill, places, clocks, the masked recipient and the
proof-of-delivery token are invented. `not-found.html` is a trimmed copy of the Bulgarian "the requested
resource does not exist" page the endpoint answers with HTTP 404 for a waybill it does not know.
