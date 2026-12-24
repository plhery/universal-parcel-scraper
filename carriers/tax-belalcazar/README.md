# Tax Belalcázar

Tax Belalcázar, the Cooperativa Integral de Taxis Belalcázar of Popayán, runs intercity passenger routes
and sends parcels and goods across the region. The shipments page of its site, taxbelalcazar.com.co,
holds its tracker form. [Official tracker](https://taxbelalcazar.com.co/envios/)

## How it works

Its tracker is its tenant on FivePostal, Fivesoft Colombia's courier software, which gives each firm its
own tracker host and API. The shared reader in [Certipostal's fivepostal.ts](../certipostal/fivepostal.ts)
reads it:

1. `direct`: `GET https://tbl.api.fivesoft.com.co/fivepostal/api/v1.0/public/tag/v3/<guide>`, the JSON
   that the tracker page `belalcazar.fivesoft.com.co/tag_detail_v1.html?d=<guide>` reads, without a
   session.

The reply is kept only when the shipment and every movement repeat the guide asked. A guide the API holds
nothing for gets HTTP 404 and the sentence "No exist information for: <guide>", read as not found only
when it names that guide. A refused request or a browser check is a failure, never not found.

## Notes

- Scan clocks are Bogotá wall clocks to the second. The branch city becomes the location.
- The guide gives the sender's and the recipient's names, the delivery address with its town, and a weight
  above 1 kg, the tariff's lowest step.
- Wordings are staged by the platform's map: only the delivery without a photo. The guide scan is left
  out. Other wordings carry no stage until a guide of this firm shows them.

## Limitations

- No guide from Tax Belalcázar is public. The found layout is read from Pronto Envíos's, and the live
  check covers the request and the not-found answer.
- The phones, images and observations in the reply are not read.

## Numbers

No public page shows a guide from Tax Belalcázar, so there is no rule. The adapter takes digits only, up
to 15, as the tracker's form does. Detection never offers the carrier: parcels reach it by an explicit
carrier.

## Testing

`npm run test:carriers:live -- carriers/tax-belalcazar` asks for an invented guide and expects not found.
`TAX_BELALCAZAR_TRACKING_NUMBER` set outside the repository also reads a guide's movements, and
`TAX_BELALCAZAR_UNKNOWN_NUMBER` replaces the invented guide.
