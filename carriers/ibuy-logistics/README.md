# iBuy Logistics

iBuy Logistics (爱拜物流) is a German parcel forwarder for shoppers in China: it collects parcels
in its German warehouse and sends them on with an international courier. Tracked through the
waybill lookup on its site.

## How it works

1. `direct`: a GET of `https://www.ibuywl.com/yundan/status.php?ydh={number}`, the page the site's
   search box opens. It needs no session or credentials. When the page names a courier hand-off, a
   POST of `lx=status_ajax&ydid={id}` to `https://www.ibuywl.com/yundan/call/status_ajax.php`, the
   request the page's script sends, returns the courier's scans.
2. `retry`: one more read when the first fails to reach the site or hangs. The first gets half of
   the budget, so the retry fits in the rest.

- The page must hold a table headed by the whole requested waybill; a table for another waybill is
  inconclusive. A page with no table under its search notice is not found. A block page, a
  refusal, a rate limit or a redirect is never not found.
- When the courier's scans fail to arrive, iBuy's own steps and the courier's number still come
  back, with the history marked as cut short.

## Notes

- iBuy's own steps are on Beijing time. Its courier label comes hours before the courier's pickup
  in Germany on Beijing time, and after it on German time.
- The courier's scans are facility-local wall clocks after a place in brackets, such as Germany or
  China; the place dates them.
- The hand-off step names the courier and its number. The number goes to the delivery carrier when
  the courier is one the adapter knows and detection accepts the number for it.
- iBuy's closing step, written weeks after the courier delivered, moves no stage.

## Limitations

- Shop order numbers are not waybills and are not found by the lookup.
- No estimate, weight or proof of delivery.

## Numbers

Waybills are CNIBUY, nine digits and DE. The sample and its source are in
[`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/ibuy-logistics`, with `IBUY_LOGISTICS_TRACKING_NUMBER` and
optionally `IBUY_LOGISTICS_UNKNOWN_NUMBER` set outside the repository.
