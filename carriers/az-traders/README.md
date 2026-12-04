# AZ Traders

Tracks shipments of AZ Traders (AZ Business Solution), a Guangzhou forwarder that consolidates importers' goods at its
Guangzhou warehouse and ships them by air and sea to Pakistan, the Gulf, the UK, Europe and the USA. Its site is
azbusinesssolution.com, whose tracking page takes the number on the receiving slip the warehouse hands out.

## How it works

The tracking page runs the Order Tracking plugin (Etoile Web Design) on the firm's WordPress site.

1. `direct`: `GET /track-your-shipment/` for the nonce the plugin's form sends, then
   `POST /wp-admin/admin-ajax.php` with `action=ewd_otp_get_order`, the number and the nonce, as the page's script does.
   The reply's `data.output` is the order's HTML: its number and one row per status (status, location, date).
2. `retry`: the same read once more after a request fails to reach the site or hangs. The first gets half of the
   budget.

Both requests carry the cookie `hc_js_gate=1`: the site answers a request without it with a "Checking your browser"
page whose script only sets that cookie and reloads.

## Notes

- Only "There are no order statuses for tracking number: <number>" for the number asked is read as not found. Any
  other refusal, a reply for another order number, and WordPress's `-1` for a refused nonce are inconclusive.
- Dates are written day first on the site's wall clock, which the page does not name, so each row keeps its wall clock
  in `local_time`.
- The statuses are wordings the firm's staff pick, without codes. "At China customs clearance" is the export
  clearance before the flight, so it stays in transit; "In Pakistan Customs" is the import clearance.
- The reply's "Order Name" is the customer's shipping mark. It is not read.

## Limitations

- No delivery has been seen, so the wording of the last statuses is not known: an unknown wording takes the shared
  wording rules.
- No estimate, weight, destination or onward courier.

## Numbers

The slips print ten digits from 1800. That shape is shared with many carriers, so there is no rule and detection never
offers the carrier.

## Links

The tracking page reads no number from its address: its link opens the empty form.

## Testing

Set `AZ_TRADERS_TRACKING_NUMBER` (and `AZ_TRADERS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/az-traders`.
