# Aloha Freight

Aloha Freight shipments are tracked on its customer portal's Quick Shipment Search.

Aloha Freight Forwarders ships less-than-truckload freight by sea between the US mainland and
Hawaii, Alaska and Guam, through terminals in Carson, California, Tacoma, Washington and Honolulu.

## Numbers

Its Quick Shipment Search takes a freight bill (PRO), invoice or quote number. No public page
shows one, so there is no rule. The adapter takes 4 to 20 letters, digits and hyphens with a digit.

## How it works

1. `direct`: one POST, as the search on `www.alohafreight.com/portal/` sends it without a login,
   cookie or CAPTCHA: `task=shipments/lookup` and the number as `keyword` to `/portal/ajax.php`.
2. `retry`: one more try when a request fails to reach the portal or hangs.

The JSON reply gives the freight bill, the vessel and voyage, and the sailing, unloading, arrival
estimate, appointment and delivery dates.

- Status "0" with the portal's "No shipments found." is not found.
- A shipment whose dates are all empty or still to come has no history yet.
- Another error, or a reply whose freight bill and echoed keyword both differ from the number, is
  inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable portal.

## Notes

- The sailing, unloading and delivery dates are the scans, staged in transit, in transit and
  delivered. They carry no time of day, so each keeps its day alone, without an offset.
- A date whose day has not begun in Guam, the most advanced clock among Aloha's terminals, is a
  planned step, not a scan. Until the delivery, the arrival estimate and the appointment are planned
  steps too.
- An invoice or quote number finds the shipment under its freight bill, so the reply's echo of the
  keyword also binds it to the number.
- The port does not say which end of the voyage it is, so it is not read as a place. The free-text
  delivery note is not read either.
- No public number is known, so the found reply is synthetic, in the layout the portal's script
  reads, and no rule offers Aloha Freight.

## Links

The search answers only by POST, so no address opens one shipment.

## Testing

Set `ALOHA_FREIGHT_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/aloha-freight`. The not-found check asks an invented number, or
`ALOHA_FREIGHT_UNKNOWN_NUMBER` when set.
