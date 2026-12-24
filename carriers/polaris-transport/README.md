# Polaris Transportation Group

Tracks Polaris Transportation Group's cross-border less-than-truckload freight, between Canada
and the United States, by PRO through the trace service its trace page asks.

## Retrieval

One `direct` GET asks `api.polaristransport.com:1984/restgateway/services/TraceAPI/Trace` with
the PRO in `Probill` and the key the trace page sends for every visitor in `APIKey`. The service
answers JSON without a session, cookie or CAPTCHA.

- The reply's `Probill_Number` must be the whole PRO asked; another one is indeterminate.
- Only the service's own answer, `Error` `Y` with no PRO and "Sorry, your Probill number could
  not be found", is not found. Another error, a reply that is not the trace and a block page keep
  their failure kinds; a 404 is a transport failure.
- A PRO listed without a status, a pickup or a delivery is no history, with the reason `listed`.
- Recognition could make the same request, but the catalog gives Polaris no recognition rank: from Europe the
  request only waits out the budget (see Network access).

## Scans and clocks

The service keeps no scan history. It gives the shipment's TruckMate status code in
`Current_Status`, the pickup's and the delivery's clocks with an offset, the scheduled pickup and
delivery windows, the towns of origin, destination and current location, pallets, weight and
whether the customs documents arrived. The adapter makes the pickup and, once the status says
delivered, the delivery its events, at the origin and at the current location. Their clocks keep
the offset the service states. The status names the stage between them, worded as the trace page
shows it ([`status.ts`](status.ts)). Until the delivery, the scheduled window's days are the
estimate. The destination is the recipient's town until the delivery names the same place, and
`POD_signed_by` is who signed for a delivered shipment. The message and a partner's tracking link
are not read.

The trace page shows a BILLED PRO as delivered, except an L PRO, whose delivery date it calls an
estimate; the adapter follows it.

## Network access

The service, the website and the bill viewer do not answer connections from Europe: the
connection times out. Residential proxies that allow only the web's usual ports cannot reach the
service's port. Consumers elsewhere supply a `fetcher` routed through a North American network
that can; proxy credentials stay with the consumer.

## Numbers

Polaris prints PROs as a letter and digits, `P` and seven digits in lookups archived from its own
trace page. The page's script treats a `P` PRO as cross-border freight with customs papers to
follow and shows `J` and `L` PROs without them; it drops spaces before asking the service, and
its help text warns that the numbers use zero, never the letter O. The adapter accepts `P`, `J` or
`L` and six to nine digits. `polaris-transport-1` suggests the `P` layout with low confidence,
since GLS's eight-character rules accept the same shape. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

The trace page opens one shipment at `polaristransport.com/en/trace-polaris.php` with the
number in `pro`, as did the former quick trace page; the French page takes the same parameter.
The former quick trace page showed each PRO in a frame from the TM4Web bill viewer on
`customer.polaristransport.com`, which takes it as `search_value`. The library reads the number
from each. That bill viewer answers `NO_RESULTS` for PROs the trace service holds, so the
adapter does not use it.

## Testing

Set `POLARIS_TRANSPORT_TRACKING_NUMBER`, optionally `POLARIS_TRANSPORT_UNKNOWN_NUMBER`, and
`POLARIS_TRANSPORT_PROXY_URL` outside Git, then run:

```sh
npm run test:carriers:live -- carriers/polaris-transport
```
