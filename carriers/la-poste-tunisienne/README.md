# La Poste Tunisienne

Tracks La Poste Tunisienne's items, Rapid-Poste's express among them, through its anonymous
e-suivi tracker.

## Retrieval

One `direct` GET opens `rapidposte.poste.tn/fr/Item_Events.asp?ItemId={number}`, a page the
server renders in windows-1256, without a session, token or CAPTCHA. The bare host serves it:
`www.rapidposte.poste.tn` answers IIS's 404 for the same path. The HTTPS certificate chain is
incomplete, so the page is read over plain HTTP.

The result table must name the whole requested item. Only the page's request to check the
number ("Veuillez vérifier l'identifiant saisi !") establishes absence. That answer does not
repeat the number, and the tracker gives it for items it no longer keeps too. Block pages,
other pages and changed tables keep their failure kinds; a 404 is a transport failure.

## Scans and clocks

Each row gives the date, the country, the office and the postal union's event in French, for
the whole journey: legs abroad, and items from abroad delivered in Tunisia. The page lists the
oldest row first. Its order stands, since rows abroad carry clocks of other countries.

Every row carries the scanning office's wall clock without an offset. A country that keeps one
civil time dates it, Tunisia on Tunis time, with the place as basis. Rows in countries with
several zones, and rows that name a partner's network ("DHL") instead of a country, stay wall
clocks. The country column holds the postal union's long names cut to fifty characters. The
last column's signatory is who signed for a delivered item; its retention reasons are left out.

Rapid-Poste hands EMS items abroad to DHL Express, and the page then links the DHL waybill. The
result names `dhl-express` and that waybill as the delivery partner.

Events whose meaning the page does not establish, such as "Veille Internationale (Export)",
keep no stage.

## Network access

The tracking host requires Tunisian egress: from elsewhere the connection times out. Consumers
outside Tunisia supply an appropriately routed `fetcher` through the adapter environment; proxy
credentials stay with the consumer. The host holds each new connection for some sixteen seconds
before its first answer and then serves every page on that connection at once, so the default budget
is thirty seconds. A recognition budget shorter than the wait never gets an answer.

## Numbers

La Poste Tunisienne and its express service Rapid-Poste track letters, parcels and EMS items,
domestic and international, by UPU S10 numbers ending in `TN`. The adapter accepts S10 items
with a valid check digit. A low, preferred rule makes it the first carrier recognition asks
about an S10 number ending `TN`, while international mail stays selected: the suffix names the
issuer, and a Tunisian item abroad may be delivered by another post. Recognition reaches the
tracker only through a consumer's Tunisian route (Network access above). International EMS
items handed to DHL also show a DHL waybill on the tracker; that number is DHL's.

## Links

The tracking form on poste.tn's home page opens
`rapidposte.poste.tn/fr/Item_Events.asp?ItemId={number}`. Rapid-Poste's tracker and the earlier
e-suivi tracker read a number from `ItemId` on `Item_Events.asp`, under `/fr/`, `/an/` and
`/ar/` for French, English and Arabic.

## Testing

Set `LA_POSTE_TUNISIENNE_TRACKING_NUMBER`, optionally `LA_POSTE_TUNISIENNE_UNKNOWN_NUMBER`, and
`LA_POSTE_TUNISIENNE_PROXY_URL` outside Git, then run:

```sh
npm run test:carriers:live -- carriers/la-poste-tunisienne
```
