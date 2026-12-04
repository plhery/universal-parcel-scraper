# Redecarga

Redecarga transports packages and freight within Colombia. The [carrier's public Gelotra tracker](https://redecarga.gelotra.com/rastrearguia)
accepts the guide printed on the shipment receipt.

The adapter calls the tracker's `GET /rastrearguia?guia=…` route and reads its server-rendered
timeline. It checks the guide echoed by the search form and any guide printed in the document
links. Status descriptions come from the visible event headings. The adapter retains the
precision of the reported wall clocks, including both the minute and second formats on the
same timeline. The document links and supplementary details are outside this adapter.

The tracker is Redecarga's host on Gelotra, a transport management system that gives each firm its
own host. [gelotra.ts](gelotra.ts) reads any firm's host from its host name, the alt text of its
logo and its own wordings, and the other firms' folders hold only those. The platform shows another
firm's page for a host it does not know, so a page under another logo is a failure, never not found.
`/rastreo?guia=…` serves the same page. `GET /api/trazabilidad/<guide>` answers JSON, which
Susencargos's own tracking page reads, with HTTP 404 and an empty `detalle` for an unknown guide;
the adapter reads the page.

The [Colombia Compra Eficiente procurement record](https://operaciones.colombiacompra.gov.co/sites/cce_public/files/documentos_adicionales_oc/cuenta_no.1_6.pdf)
publishes two guides. They returned nine and two dated events. Select Redecarga explicitly.

Set `REDECARGA_TRACKING_NUMBER` and run `npm run test:carriers:live -- carriers/redecarga`.
