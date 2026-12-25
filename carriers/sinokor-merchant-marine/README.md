# Sinokor Merchant Marine

Select Sinokor Merchant Marine explicitly and enter the complete Sinokor bill of lading number from the [guest tracking page](https://ebiz.sinokor.co.kr/Tracking).

## Retrieval

The adapter checks the booking through the public tracking form and then reads its tracking table. It verifies the returned bill field and any sea waybill reference in the table. It preserves the carrier's actual dated events and their printed local times.

Port departure and arrival count as transit. Sinokor uses the same pickup and return text at origin and destination. A return before any departure is the loaded container brought to the terminal, and one after an arrival the container the consignee emptied: the cargo is delivered once the last of the bill's containers is back. Pickups remain unstaged. Scheduled vessel movements are no scans: those still ahead are given as planned steps.

## Testing

`SINOKOR_MERCHANT_MARINE_TRACKING_NUMBER=… SINOKOR_MERCHANT_MARINE_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/sinokor-merchant-marine`
