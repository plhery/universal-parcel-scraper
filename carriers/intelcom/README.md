# Intelcom / Dragonfly

Tracks Canadian Intelcom and Dragonfly shipments through the Canadian Dragonfly portal's anonymous tracking service. Dragonfly Australia and Netherlands use separate services.

## How it works

1. `direct`: GET the public Canadian tracking endpoint. A successful reply must identify the requested shipment; only the service's explicit `not_found` reply establishes absence.

Observed Canadian status codes establish milestones even when the English label is a marketing phrase. Other wording uses shared classification, with that provenance retained. Offset-bearing scan times and epoch milliseconds keep their instants. A dated current status without history is returned as a summary.

A return collected from the customer has its own codes. The service flags a collected return as delivered, which the adapter does not take as a delivery.

The delivery estimate is the one the tracking page shows: a time window once a driver has the parcel, otherwise a day, taken in the timezone of the service's own estimate. There is none for pickups, problems, deliveries or a window that has passed. The sender is the client the tracking page names, and it names only some clients. A return collected from the customer names none, since the client is its recipient; its `sender_name` is null, so a name an earlier check gave is dropped.

The reply names no country. This service's parcels are delivered in Canada, which is the destination except on a return ([homeDestination.ts](../../places/homeDestination.ts)).

## Limitations

Merchant references can identify Intelcom shipments without an Intelcom prefix. `INTLCM` numbers, including the lettered series such as `INTLCMD` and `INTLCMJ`, are
Intelcom identifiers; the adapter sends the complete value. Detection suggests Intelcom for the `CRIN` and `ESIG` families and for the senders' prefixes in `intelcom-senders`, whose numbers its tracker answers, and recognition asks the tracking service, which knows a `CRIN` number from the sender's notice before the first scan. Stallion Express prints its dated shipment code behind `SE` on the labels it hands to Intelcom, and Intelcom's tracker knows that number too, so `intelcom-stallion-se` suggests Intelcom after Stallion Express for it. Intelcom's own notices also print five letters and fifteen digits; `BAIN` and a letter suggest Intelcom by themselves, and any other five letters are read as Intelcom's only where its name or its link stands beside the number (`namedOnly`). Other shipper and merchant references need an explicit carrier or an Intelcom tracking link. The recipient's name is read, except on a collected return. Where a delivered parcel was left, or that somebody took it, follows the scan's label in brackets, and so does the reason a round failed ("The business was closed"); the service's whole sentence is the scan's `original_description`. After a missed round or on a problem, the longer sentence under the label ("The driver will give it another go very soon") is the `waiting_reason`. The town, province and postcode of a round or a delivery are the recipient's address. The driver the page names ("… has delivered your package") is `courier_name` once the parcel is on its round, and stays out of the scans' words; the place a delivered parcel was left is also `delivery_note`. Proof images are not read, nor the client and service codes the page does not show. Local scan clocks stay unresolved because Canada spans several timezones.

## Testing

`INTELCOM_TRACKING_NUMBER=... npm run test:carriers:live -- carriers/intelcom`
