# Domex

Domex, run by Domestic Express, is a Sri Lankan courier. Its branches collect parcels from
senders, online shops among them, and pass them through its sorting hub to the branch that
delivers. Tracked through its tracking page.

## How it works

1. `direct`: one GET to the public JSON service the result page calls,
   `https://domex.lk/track.php?ajax=1&trackingNo={number}`. It needs no session or credentials.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets
   half of the budget, so the retry fits in the rest.

- The shipment details and every history row must identify the requested whole waybill.
  A generic retrieval failure stays inconclusive. A redirect or missing endpoint is a transport failure.
  The parser can also read a fully rendered waybill or the older number-bound missing notice.
- Recognition makes the same request.

## Notes

- Scans keep the source's seconds and fractional seconds. An explicit offset takes precedence.
  A clock without an offset uses Colombo time for this domestic service.
- A status line names the branch, hub or department that recorded it after "By", as
  "Parcel Received By {branch}". The wording before it stages the scan and the branch is its
  location. A line recorded at the sender's premises or by a head office department keeps its
  whole wording and has no location.
- Domex's customer is the sender, so "Return To Customer" is a return. The way back starts with
  "Return To Next Branch", and the hub and branch scans up to the return read as the return
  under way.
- A held parcel stays at the delivering branch, often day after day, and is an exception until
  it goes out again.
- The head office closes a waybill's accounts days after its journey ends; that line moves
  nothing.
- The JSON reply's sender is read. A rendered waybill also gives the recipient's name and town,
  who took the parcel, and the booked weight in grams, where a single gram stands for a parcel
  nobody weighed. "Delivered by", which can be a branch as well as a courier, the addresses and
  phone numbers, the pickup date, the payment, the item type, the piece count and the scans'
  remarks are not kept.
- The home page's script still holds an older lookup on connectmesecure.com that no button
  calls. Domex's merchant API also tracks waybills, with an account's token. The adapter uses
  neither.

## Limitations

- No estimate or service, and from the JSON reply no recipient or weight.

## Numbers

Domex waybill numbers are digits: its API documentation shows eight and nine. The tracker also
knows waybills of two letters and nine digits. Many carriers print such runs, so no rule claims
them and preflight does not ask the adapter. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

The tracking forms on domex.lk open `domex.lk/Order-Details.php?wbno={number}`, and the
former tracking page read the same parameter.

## Testing

`npm run test:carriers:live -- carriers/domex`, with `DOMEX_TRACKING_NUMBER` and optionally
`DOMEX_UNKNOWN_NUMBER` set outside the repository.
