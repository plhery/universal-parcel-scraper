# Speedaf

Speedaf Express (速达非) is a Chinese-owned courier network in Africa, the Middle East,
Pakistan and a few European countries. It flies parcels from its warehouses in China and
delivers them itself in the destination country. Mauritius and La Réunion have no site of their
own but use the same tracker. Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `POST https://www.speedaf.com/publicservice/v1/api/express/track/listExpressTrack`
   with the body `{"mailNoList":["{number}"]}`, as the tracking page's script sends it. It needs
   no cookie, token, key, signature or browser. The JSON reply has one entry per number, with the
   destination country, a few waybill flags and the scans, newest first.
2. `retry`: one more try when the request fails to reach the site or hangs. The first try gets
   half of the budget.

- The tracker reads a number in lower case as unknown, so the number is sent in capitals.
- The service answers HTTP 200 for every number, including errors. A 404 or a redirect is a
  moved route, not a missing parcel.
- The entry must echo the number asked. An entry without a destination country or a scan is a
  number Speedaf does not know: not found. An entry with its country but no scan is a waybill
  whose scans are not shown: no history, with the reason `listed`, since Speedaf knows the
  waybill. Older parcels answer so, and so does an AliExpress parcel Cainiao is still sorting
  in China, before Speedaf's warehouse scans it. Cainiao's tracker answers the same number with
  those rows. A waybill whose only scans are those the page hides is listed the same way.
- `success: false` with an error message is inconclusive, or a rate limit when the message says
  the client asks too often.
- Recognition makes the same request.

## Notes

- Each scan's `time` is the scanning site's wall clock and `timezone` its offset in hours: 8 in
  the Chinese warehouses, then the destination's, such as 1 in Nigeria or 4 in Mauritius. The
  adapter returns the time at that offset, which keeps a history crossing from China in order. A
  scan without a usable offset keeps its wall clock.
- The scan's `action` stages it, with its `subAction` when that differs: the provider code is
  `action:subAction`, such as `3:3001` for an arrival at a distribution centre. Issue scans
  (`-1`) give their reason only in the sub-action, so the map stages the reasons it knows, a
  rescheduled delivery or a refusal, and leaves others to the wording. The action labels come
  from Speedaf's WooCommerce plugin; the tracker also uses actions the plugin does not list.
- The wording is English, else Chinese. The local-language wording can be in a language whose
  labels the adapter does not know. Pickup, delivery and signature scans name the courier, the
  scanning clerk and the recipient, and in some countries the courier's phone. The adapter
  removes the clerk's name. The courier, their phone and the recipient who signed stay in the
  wording, which is staged without them. The recipient who signed gives `signed_by`, and the
  courier of the newest delivery round `courier_name`, with the phone when it isn't masked, until
  the parcel moves on. The courier who collected the parcel is not the one who brings it.
- The notice to collect a parcel names its site, the pickup point, but not the code itself.
- The page hides action `-2` unless the waybill carries its exception flag, and the adapter does
  the same.
- Sites are Speedaf's own names and codes inside the wording, so their scans have no location. The
  Chinese warehouses' rows open with labels in square brackets, the warehouse and then a
  department cut at a fixed length: the adapter takes the city as the scan's place and leaves
  the labels out of the wording. The rows of the destination's customs and of the first warehouse
  there open with the country's name in 【】, which is the scan's place.
- `taxPayStatus` is 1 while a tax is to pay, when the page links to the payment, and 2 once it is
  paid. While it is 1, the scans that carry the link ask the recipient for the duties. The link
  itself, the proof-of-delivery photo and the scanning device are not kept.
- A multi-piece waybill lists its pieces under other numbers. Only scans carrying the number
  asked are read; the pieces are not followed.
- A piece's number, its main waybill's and six more digits, gets the waybill's entry instead:
  no number or scan of its own, the main waybill (`mainCode`) and its pieces (`transitList`,
  `signList`, each a `subMailNo`). When the asked number is one of those pieces, the adapter asks
  for its scans as the tracking page does, with
  `GET https://www.speedaf.com/publicservice/v1/api/express/track/expressTrack/details?mailNo={piece}`,
  in the same step and budget. The result names the main waybill as the shipment, and its pieces
  when the lists hold as many as `subTotalQty`. The main waybill's number gets the same entry and
  has no scans of its own: it is listed with no history.

## Limitations

- The only delivery day is the one an issue scan moves the delivery to ("Reschedule Time"), until the next
  round or a scan after that day. No other estimate, weight, service, location or sender, and no
  recipient beyond who signed, whom many deliveries don't name.
- The tracker does not know Cainiao's own references for the same parcels.

## Numbers

Speedaf numbers start with the destination country's code. Its tracker answers two layouts:

- the country code and twelve digits, sometimes followed by `T`;
- the country code, nine digits and a letter, `R` in most samples. AliExpress shows its buyers
  this number for parcels Speedaf delivers, and Speedaf's tracker answers it as its own waybill
  from the Chinese warehouse on.

The rules take only a prefix for a country where Speedaf numbers have been seen. `speedaf-r`
detects the second layout with high confidence: no other carrier's numbers in the corpus or the
harvested pages end in a letter after nine digits. It takes `AL`, `AO` and `TZ` for the Albanian,
Angolan and Tanzanian numbers its tracker answers; no public page shows one, so the corpus holds a
made-up number for each. `speedaf-12` only suggests
Speedaf, because the same country-and-digits shape turns up in Instabox and Bring samples. It
takes `IE`, `CV`, `CH` and `GP` too: Speedaf's site lists a customer service in Ireland, its tracker
answers numbers in that layout with Cabo Verde or Switzerland as their destination and a Guadeloupe
one as its own, and numbers of all four have been seen, but no public page shows one, so the corpus
holds made-up numbers. `speedaf-12t` detects the
twelve digits followed by `T` with high confidence: no Instabox or Bring number ends in a letter,
and no other carrier's number in the corpus does after one of these country codes. A letter O typed
among the digits, `NGO` for `NG0`, reads as a zero, since the tracker knows the number only with it.
The samples and their sources are in [`numbers.json`](numbers.json).

## Testing

`SPEEDAF_TRACKING_NUMBER=... SPEEDAF_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/speedaf`
