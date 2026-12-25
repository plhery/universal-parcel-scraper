# Cadena Courier

Select Cadena Courier and enter the numeric guide. The carrier’s guest search posts the guide and opens its matching result row. The adapter checks the guide in the list and again in the detail panel. [Official tracker](https://guias.cadena.com.co/tracking/consulta.aspx)

The adapter reads the dated event grid and keeps the carrier’s Bogotá local clocks. It also reads the recipient's name, address and town. The page's places for who received the parcel, the weight and the sender are not read: no reply seen fills them. It makes no map or proof-of-delivery request. The carrier’s displayed history determines the result.

```sh
CADENA_COURIER_TRACKING_NUMBER=… CADENA_COURIER_MISSING_NUMBER=… npm run test:carriers:live -- carriers/cadena-courier
```
