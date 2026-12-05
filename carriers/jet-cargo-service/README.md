# Jet Cargo Service

Jet Cargo Service S.A.C. is a cargo and parcel company in Callao, Peru, that carries orders between its agencies
in Peru. Its site is www.jetcargoservice.com.

## How it works

The site's tracker is an Angular page that asks the company's REST service for one order:

1. `direct`: one GET to `https://appjcs.com/rest/index.php/ordenes/obtener_orden/<number>`. A held order comes
   back as JSON with its timeline dates and any reasons a delivery failed;
   `{"error":true,"mensaje":"La orden no existe"}` is the answer for a number it does not hold, the only not-found.
2. `retry`: the same request once more after it fails to reach the service or hangs.

No account, key, cookie, CAPTCHA or browser is needed. Recognition asks the same lookup.

## Notes

- The order is read only when its `idordenservicio` is the whole number asked. Another error, an empty list or
  another order is indeterminate.
- The page draws four fixed steps, each lit by a flag and dated by a field of the order: `Registrado en Origen`,
  `Despachado a destino`, `Recepcionado en agencia destino` and `Entregado al Consignatario`. A delivered order
  (`ENTREGADO`) lights them all. The adapter keeps the lit steps that carry a date, with the origin agency as the
  place of the first two and the destination agency for the others, and each failed delivery under the page's
  heading `Motivo no entrega`.
- No order has been seen. The found fixture is synthetic, in the fields the page's script reads, and dates are read
  as the PHP service writes a MySQL date or as a Peruvian day-first date; any other date fails as a changed reply.
- The dates keep their wall clock in Peru: the service names no zone.
- The page also shows the sender, consignee, receiver, the receiver's identity number, the address, the pieces and
  photos of the delivery. The adapter keeps only the weight.
- The page sends what is typed as it stands, so hyphens stay in the number asked.

## Limitations

- No number shape is known, so any reference of four to thirty letters, digits and hyphens with a digit is asked.
- No delivery estimate.

## Numbers

No public page shows one of its order numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: orders reach it by an explicit carrier, a universal provider's carrier name or a timeline link.

## Links

`https://www.jetcargoservice.com/timeline/<number>` opens one order on the tracker.

## Testing

Set `JET_CARGO_SERVICE_TRACKING_NUMBER` (and optionally `JET_CARGO_SERVICE_UNKNOWN_NUMBER`) outside the repository
and run `npm run test:carriers:live -- carriers/jet-cargo-service`.
