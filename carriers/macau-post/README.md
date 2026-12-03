# Macao Post

Macao Post (澳門郵政, Correios de Macau) is run by Macao's Post and Telecommunications Bureau (CTT), a government
bureau. Its site is ctt.gov.mo.

## How it works

1. `direct`: one `GET https://www.ctt.gov.mo/CTTServices/Service.asmx/GetRMTrace2JSON?callback=cttTrack&itemno={number}&opt=en-us`,
   the JSONP service the item inquiry page's script asks. The page's image code is checked only in the browser, and
   the service answers without a session.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The reply must call the named callback with one JSON object. A message saying the item is not found is not found;
  the page shows any other message in place of the rows, and the adapter leaves it inconclusive.
- A found item's rows each give a description, an office and an instant as .NET's `/Date(milliseconds)/`. The page
  holds no list of event codes, so rows take the shared wording rules, in English as the adapter asks.
- An entry that names an item number must name the number asked.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- No delivery estimate, weight or recipient.

## Numbers

Macao Post gives registered items, parcels and EMS items UPU S10 numbers ending `MO`, as its tracking page's examples
show. The suffix names the issuing post, not the one that delivers, so detection keeps the generic postal entry and
recognition asks Macao Post to confirm. The adapter takes UPU item numbers starting L, C, E, R or V, the ones the
page's script asks the service for.

## Links

The tracking page looks numbers up in place, so no address names one item.

## Testing

Set `MACAU_POST_TRACKING_NUMBER` outside the repository for a found item and run
`npm run test:carriers:live -- carriers/macau-post`. The not-found check asks an invented number, or
`MACAU_POST_UNKNOWN_NUMBER` when set.
