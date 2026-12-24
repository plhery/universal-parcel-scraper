# HUB Delivery

HUB Delivery shipments are tracked on its own web tracking.

HUB Delivery Incorporated is a regional courier and cartage carrier in Wilmington, Massachusetts,
serving New England. It is not Hub Group's final-mile network. Its site is hubdelivery.com.
17TRACK spells its name "HUB Delivery Incorporarted", so that spelling is an alias.

## Numbers

Its tracker finds a shipment by its package id, PRO number or bill of lading. No public page shows
one, so there is no rule. The adapter takes 4 to 40 letters, digits and hyphens, with a digit.

## How it works

The tracking page's script asks `podtracking.hubdelivery.com:3000/GetSearchInfo` for the number as
`searchfor`, without a session or CAPTCHA. The adapter asks for the number alone and reads the result
that echoes it: the shipment's record, which holds a status and dates rather than a scan history. A
lookup that fails to reach the tracker or hangs gets one more try.

- Error code 401 is a number the tracker does not hold: not found.
- A record without a status or a ship date that has come has no history yet.
- Another error code, or a reply without a result for the number, is inconclusive. HTTP 429 is a
  rate limit, a browser check a challenge, and another HTTP answer an unavailable tracker.

## Notes

- The history is the ship date and the status. The status is dated at the completion when there is
  one, else at the record's last change. A completion, which the page shows with its receipt and
  signature, reads as the delivery unless the status words another stage.
- The status is free text without codes, so the shared wording rules stage it. No status has been
  seen live, so `statuses.json` is empty.
- The scheduled day and window are a planned step until the completion.
- The shipper's name, the consignee's name and address, the bill's weight in pounds and, once
  delivered, the receipt's name are read, as the page labels them.
- Times carry no zone and are kept as wall clocks; a date without a time keeps its day alone. The
  tracker's own image route reads a ship date as month, day and year.
- The tracking server sends its certificate without DigiCert's intermediate, which Node does not
  fetch itself, so the adapter trusts that intermediate for its requests.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers HUB Delivery.

## Limitations

- The shipper's address, the consignee's contact, references, piece ids, notes, the signature and
  over, short and damaged counts are not read. Neither is the status comment, which is free text.
- A search that finds several records shows the first, and so does the adapter.

## Links

The tracking page opens numbers from its `search` parameter.

## Testing

Set `HUB_DELIVERY_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/hub-delivery`. The not-found check asks an invented number,
or `HUB_DELIVERY_UNKNOWN_NUMBER` when set.
