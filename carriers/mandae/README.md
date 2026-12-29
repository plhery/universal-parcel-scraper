# Mandaê

Mandaê, also branded Nuvem Envio/Mandaê, ships Brazilian stores' parcels through partner carriers and
tracks them on Rastreaê. The adapter reads Rastreaê's record of one code through the TRAWL browser
service.

## Numbers

Mandaê's code is a four- or five-letter store prefix followed by the store's item number, five to
nine digits; older parcels have a bare number. Some stores' codes hold a hyphen, the day and a
ten-digit counter instead, `BTON-` and sixteen digits. Rastreaê also takes the partner carrier's
code for the parcel and answers it with Mandaê's record.

The prefix belongs to the store, not to Mandaê, and letters before digits are the shape of many other
carriers' numbers. So the rules list the prefixes Rastreaê is known to hold, all at low confidence:
the stores that number their parcels in nine digits, and those that count up in fewer. A code of
another store needs the carrier chosen or a Rastreaê link. Browser recognition asks Rastreaê, for a
lookup from outside Brazil only after the other candidates.

## Retrieval

Rastreaê's result page, `rastreae.com.br/resultado/{code}`, asks
`rastreae.api.mandae.com.br/v2/rastreamentos/{code}`. AWS WAF answers a call without its token with
a challenge (HTTP 202), which the page's script solves before asking again, so a plain HTTP client
gets no reply. TRAWL opens the page and captures that call's reply for the whole code. The former
`external/v1` API answers 404 for every code.

The reply holds the order's state (`situacaoEncomenda`), its milestones and its scans
(`historico`), each a short title, a sentence for the recipient and an instant with its offset. The
titles set the scans' stages. A state the tracker's script shows as finished or as a problem, such
as delivered, returned, lost or awaiting pickup, sets the parcel's stage when no scan says so; the
other states leave it to the scans. The promised arrival day (`dataChegadaVendida`) is the estimate
until delivery.

## Choices

- A reply is taken only for the code asked or for the partner code its hand-over scan names
  ("postada via … com o código …"); asked by the partner code, Mandaê's own code is the canonical
  number.
- Rastreaê answers a code with a day and a counter only when it is asked with its hyphen, so the
  adapter and the link put it back.
- A scan's instant keeps Rastreaê's offset and drops the milliseconds some scans carry.
- A partner's scans can all come within a day's first 23 minutes, on whole minutes, even ahead of the
  hand-over to that partner: their clocks lost the hour, so each keeps its day alone.
- What the sentence beside a title adds follows the title in brackets, such as the partner's own
  words about the scan. Mandaê's stock sentences, which repeat the title, are left out. A title no
  rule reads stays alone, with the sentence in `original_description`.
- The partner's name and the milestones are not read. The hand-over names the partner by an internal
  key. The milestones repeat the state and the scans or give a plan, a collection (`Coleta Prevista`)
  or a delivery (`Entrega`) still to come, in the same field.
- A 404 is Rastreaê's own "not found", which leaves the parcel's absence unproven; an order
  without scans is listed without history.

## Limitations

No public sample has shown a returned or awaiting-pickup parcel, so those stages come from the
script's state names and no scan title for them is mapped. A lost parcel keeps its last scan; only
the state says it is lost. Partner hand-overs give no
delivery hand-off: the partner's code is Mandaê's key for it, not a number the partner's tracker
was seen to answer.

## Links

Rastreaê opens one parcel at `rastreae.com.br/resultado/{number}`, where it also sends an address with
the code right after the host. The former tracker used
`app.mandae.com.br/rastreamento/{number}`.

## Testing

`npm run test:carriers:live -- carriers/mandae` with `FLARESOLVERR_URL` and
`MANDAE_TRACKING_NUMBER` set outside the repository.
