# TransNatur

TransNatur is a Spanish road transport and parcel company based in Paterna, Valencia, that
carries groupage across Spain and Portugal and hands shipments abroad to partner agents. Its site
is transnatur.com. Tracked through its customer portal's own connection.

## How it works

1. `direct`: the tracking page on `portal.transnatur.com/crm/track/{number}/` is a Blazor Server
   app built with Radzen. Its HTML is an empty shell, and the server renders the shipment over a
   SignalR connection. The adapter holds that connection over HTTP long polling, with no browser,
   cookie, token or key:
   - `GET /crm/track/{number}/`, the shell, which names the head's and the body's components.
   - `POST /crm/_blazor/negotiate?negotiateVersion=1` for a connection token.
   - Polls and posts on `/crm/_blazor?id={token}`: the `blazorpack` handshake, `StartCircuit`
     with the page's address, its components and the component state the shell carries (none,
     which the server still asks for), then each render batch, acknowledged as the browser does,
     until the page shows the shipment or an alert.
   - `DELETE` on the same address, so the server drops the circuit at once.

- The shared Blazor Server client holds the connection, in
  [`blazorCircuit.ts`](../../core/transport/blazorCircuit.ts).
- While the server looks the number up, the grid shows its loading state with an empty line. A
  known number fills it within a second.
- An unknown number gets an `Invalid reference` alert in place of the grid after a few seconds.
  It counts once the server has started the page. Any other alert is a failure, not a missing
  parcel. A number one digit away from a real one can be another real shipment, so the number's
  layout cannot rule anything out.
- The header names the shipment as `Shipment {number}`, and must name the requested one.

## Notes

- Each step has a day and a wall clock to the minute. The page names no zone; the clocks are
  Madrid's in Spain, as a universal provider's instants for the same steps confirm, so they stay
  `local_time` and the result reads them on the place's zone.
- A step names a country, from its flag and name, and for a terminal its town, kept as
  `town, country`.
- The office's file and the booked pickup can be filed after the pickup itself; the shared result
  reads them as no step back.
- The portal answers in English to a request without a language.

## Limitations

- The grid can page a long history, oldest first. The adapter reads the first page and marks such
  a history truncated.
- No delivery estimate, weight, names or proof of delivery, and no times with an offset.

## Numbers

No public page shows a TransNatur number, so there is no rule. The adapter asks for any run of 6
to 30 letters and digits with a digit, since the tracker takes the number in its path.

## Links

The tracker takes the number in its path.

## Testing

`npm run test:carriers:live -- carriers/transnatur`, with `TRANSNATUR_TRACKING_NUMBER` and
optionally `TRANSNATUR_UNKNOWN_NUMBER` set outside the repository.
