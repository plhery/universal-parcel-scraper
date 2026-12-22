# Air France KLM Martinair Cargo

Air France KLM Martinair Cargo parcels use enabled universal providers. There is no dedicated adapter.

Air France KLM Martinair Cargo is the joint cargo business of Air France, KLM and Martinair in the Air France-KLM group, run from Paris-Charles de Gaulle and Amsterdam Schiphol. It sells the holds of Air France and KLM flights and the group's freighters, Martinair's included. ParcelsApp lists it as Air France Cargo and KLM Cargo, with the site afklcargo.com, and Track123 as 法国航空公司 (Air France), 荷兰皇家航空公司 (KLM) and 马丁航空 (Martinair).

## Numbers

Its air waybills are the prefix 057 for Air France, 074 for KLM or 129 for Martinair, as [IATA's accounting code list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf) gives them, and eight digits. `numbers.json` holds three from USDA APHIS inspection reports. Every airline's waybills share the format, so there is no rule.

## Why there is no adapter

The tracking page of www.afklcargo.com asks `GET https://www.afklcargo.com/mycargo/api/tnt-api/shipments/<prefix>-<serial>`, whose JSON lists milestones with their events and times. Akamai's bot check covers that path: it resets a script's request, and a headless browser's too, although the page itself loads. An adapter needs a browser that passes the check.

The canary checks the group's Martinair site, www.martinair.com, because www.afklcargo.com turns away most scripted clients.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
