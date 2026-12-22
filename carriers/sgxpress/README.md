# SGXpress

SGXpress of Adachi, Tokyo ships cross-border e-commerce parcels from its own warehouse over its
own routes, and packs orders for online sellers. It is not Sagawa's SGX, which is
[SGH Global Japan](../sagawa-global/README.md). Its line to China flies parcels from Narita and hands
them to a Chinese courier after clearance.

## Numbers

Its tracking page takes a tracking number (追跡番号). The public sample is twelve bare digits, a shape
many carriers print, so there is no detection rule.

## Retrieval

1. `direct`: `GET https://www.sgxpress.com/query/?logic_num={number}`, the page its query form opens,
   with no cookie, token or check.
2. `retry`: the same request once more after a network failure.

The page echoes the number after 追跡番号： and lists its rows newest first, or reads 未查詢到信息 for a
number it does not know, which is not found. An echo of another number is inconclusive.

## Clocks

Its own rows, at the Tokyo warehouse, on the line haul and through Chinese customs, state no zone. The
warehouse is in Tokyo and the line system writes Chinese, so they keep their wall clocks. The Chinese
courier's rows it relays after the clearance row are read on China's clock.

## Wording

The Chinese courier's rows name the courier with a phone, give depot phones and a depot's address, say who
signed or where the parcel was left, and add estimated arrivals and courtesies. The adapter keeps each row's
place and sentence with all of these but the estimates, one-time codes, and the advice and courtesies that
give no phone. A named signer is `signed_by`. A row is staged by its words without the people, phones and
addresses. The clearance row's note gives the number the domestic courier carries
the parcel under; it is read as the delivery partner when detection names its courier with high confidence.

The scans are staged by `statuses.json`, matched by the first code a sentence holds, since the shared
rules read neither its own sentences nor Deppon's. Arrival at its Tokyo warehouse (包裹已经送达) is no delivery.

## Links

The tracking page's form opens `www.sgxpress.com/query/?logic_num=<number>`, and the library
reads the number from `logic_num`.

## Testing

`npm run test:carriers:live -- carriers/sgxpress` reads the public sample, or `SGXPRESS_TRACKING_NUMBER`
when set, and a made-up number, or `SGXPRESS_UNKNOWN_NUMBER`, as not found.
