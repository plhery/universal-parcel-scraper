# EPEX Colombia

Select EPEX Colombia and enter the numeric guide issued by Expreso Palmira Encomiendas. Its public form posts the guide to the carrier’s WordPress tracking endpoint. The adapter verifies the returned expedition number and recognizes a guide-specific missing response sent with HTTP 200. [Official tracker](https://epex.com.co/rastrea/)

The guest result gives dated statuses in Colombian wall time without a stated offset. The adapter keeps both scans when different statuses share the same timestamp. It leaves `Pendiente En Agencia` unmapped because the status alone does not confirm collection. The guide gives the recipient's name and delivery address; when the street's place says `Oficina`, only the postcode and town are kept. The sender's address, contact and courier details, incident notes, coordinates and delivery images are omitted.

```sh
EPEX_COLOMBIA_TRACKING_NUMBER=… EPEX_COLOMBIA_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/epex-colombia
```
