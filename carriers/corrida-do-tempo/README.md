# Corrida do Tempo

Corrida do Tempo is a courier and logistics firm in Lisbon, Portugal, serving businesses around the
clock, with a warehouse in Frielas and an office in Vila Nova de Gaia. Its site, corridadotempo.pt,
links the tracking page from its menu. Select it explicitly to track a shipment by its twelve-digit
service code, including leading zeroes.

## How it works

Its tracking page runs on an older version of ENOVO TMS's customer portal, the one
[Activos24](../activos24/README.md) runs, read by the shared reader in
[portal.ts](../logisimple/portal.ts) with Corrida do Tempo's host, route and not-found wording:

1. `direct`: one `GET https://corridadotempo.pt/seguir-servico?tracking={number}`, as the page's
   search form submits it. No cookie, token, CAPTCHA or browser is needed.
2. `retry`: the request once more when it fails to reach the site or hangs. The first try gets half
   of the budget, so the retry fits in the rest.

An unknown code gets "Nenhum serviço encontrado com o código indicado." under the search form, read
as not found only when the form echoes the whole code asked. The page answers HTTP 200 either way,
so a redirect or a 404 is a moved route, and a firewall page or a 403 is a challenge.

## Limitations

- No found page has been seen. The site's stylesheet styles the older version's result card: the
  card headed `TRK#{number}`, its field rows, and the scan table with its state and details cells,
  as on Activos24's found page. The reader reads that card; any other page, the other version's
  "Envio não encontrado." included, is a schema failure, never a not-found.
- The live check covers the request and the not-found answer. State names have not been seen, so
  the shared wording rules stage the scans, and a scan they do not read has no stage.
- No provider codes or offsets; a service or a weight only where the page names one.

## Numbers

No public page shows one of its service codes; the form's placeholder is the only example. Twelve
bare digits fit many carriers, so there is no rule and detection never offers the carrier. The
unknown fixture is the page's answer to its own example; the found card in the tests is made up.

## Links

`corridadotempo.pt/seguir-servico?tracking=<number>` opens one shipment. Older links put `/pt` or
`/en` before the route.

## Testing

`CORRIDA_DO_TEMPO_TRACKING_NUMBER=… CORRIDA_DO_TEMPO_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/corrida-do-tempo`
