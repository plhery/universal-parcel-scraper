# Pronto Envíos

Select Pronto Envíos and enter the numeric guide for Colombia’s Pronto Envíos Logística. The official form opens its carrier-specific FivePostal page. [Official tracker](https://www.prontoenvios.com.co/consulta_fivepostal.php)

The adapter uses the public shipment reply and checks the guide number in the shipment and in each scan. It retains the carrier’s Bogotá local clocks and city names. The request and the reading are the FivePostal reader in [Certipostal's fivepostal.ts](../certipostal/fivepostal.ts); this folder adds Pronto Envíos's host and its wordings. The guide gives the sender's and the recipient's names and the delivery address with its town. Notices, digital copies, manifest paperwork, signatures and phones stay out. A digitized return record indicates an unsuccessful delivery. An explicit delivery scan establishes delivery even if the tracker subsequently logs certification or a digital copy.

```sh
PRONTO_ENVIOS_TRACKING_NUMBER=… PRONTO_ENVIOS_MISSING_NUMBER=… npm run test:carriers:live -- carriers/pronto-envios
```
