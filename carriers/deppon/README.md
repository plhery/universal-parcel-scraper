# Deppon

Reads Deppon's public tracking gateway through HTTP, including its image-slider verification.

Deppon (德邦) is a Chinese express and freight carrier, now part of JD Logistics. Its tracker
also follows its parcels to Taiwan.

## Retrieval

The [official tracker](https://www.deppon.com/orderTrack) gets a `blockPuzzle` from
`/gwapi/messageService/eco/message/captcha/getCaptchaAction`. The adapter matches the
transparent tile's texture to its slot, submits the native pixel offset to `checkCaptchaAction`
in the page's AES envelope and requires the server's accepted verification before tracking.
An uncertain match or a refused answer brings a fresh puzzle, three at most per lookup, after
which it remains a challenge; a rate limit stops at once. Each lookup owns its challenge and cookies.

It then posts one whole waybill to `/gwapi/trackService/eco/track/queryNewTrack` with the
single-use verification. The returned `billNo` must match, and `tracks` supplies the history.
Operation types stage known scans; unknown types do not inherit the page's generic transit icon.
`ESTIMATED_SIGNED` is the tracker's forecast, listed first on its own future clock: its day is the
expected delivery, not a scan, until a scan of a later day or a station that holds the parcel.
`CROSSBORDERDELIVER` is the cross-border line's row, a state label before the line's own words in
brackets: the label stages it, so the line's "Package Picked Up" under "国内运输中" is transit, not a
pickup from the sender.
`ERROR` ends a round without a delivery and `OPERATETRACK` is a branch's notice, so their words stage
them: a refusal, an unanswered call, a parcel sent on to another branch, or one sent back under a new
waybill, which its text names: this one ends there, even after a signature, before the sender has the
parcel. `FAILED` is a refusal
at the door with the parcel "being returned": the scans after it, worded as on any trip, are read as
the way back, and `BACK_SIGNED`, in the words of the recipient's signature, is the sender's. A
recipient's signature after a refusal still counts as the delivery. A provider's copy keeps no type, so there a
signature is the sender's once a hub or branch has passed the parcel on.
A scan's place is the branch or hub in `orgName`, without the letter in brackets some names open with and less a line's internal name, or the town a
`快件途经` sentence passes. A sentence that ends on another carrier's waybill (承运物流单号), such as JD's
for the round in Hong Kong, names who delivers and under which number.
Clocks without offsets stay local. Scans keep Deppon's whole sentence, less a phone's label that has
no number. The person a signature names is `signed_by`, and where a delivery left the parcel is
`delivery_note`: for a place it calls another (其他签收), the one in brackets. The station a parcel is stored at (暂存至) is `pickup_point`. The courier and their phone come from the newest sentence that names one in Deppon's
fixed wording (快件交给, 派件员：, 快递员：); a phone without a name, the branch's, its manager's and the
staff number are not the courier's. The shipment's `receiverName` and `receiverAddress` are the
recipient. Transport diagnostics retain no
verification material.

The carrier-linked [Android app](https://sj.qq.com/appdetail/com.deppon.dpapp) bundles the
same tracking gateway and slider endpoints. Recipient details, signatures and courier-location
operations use separate routes and are outside this adapter.

## Limitations

`deppon-dpk` names Deppon for `DPK` and twelve digits, the express waybills a published
enforcement notice and universal providers attribute to its network. Its other waybills are plain
digits that this shape cannot tell apart, so the request builder accepts them without establishing
ownership. There is no cheap recognition, and no account is used. Changed puzzle geometry or weak
texture can prevent a solve; enabled universal providers remain the fallback. They relay Deppon's
sentences without its operation types, so the shared relay rules read its order, pickup, hubs
(转运场), branches (经营分部), cities on the way, round and signature as its codes stage them.

Deppon's Huawei cloud firewall answers HTTP 418 with a block page to addresses outside Greater
China, browsers included, and the adapter reports it as a challenge. Hong Kong and mainland exits
pass, so a consumer routes `www.deppon.com` through one.

## Links

The site's own search opens `orderTrack?value=` with the numbers as a JSON array, and the catalog
link does the same for one number. The page asks for its slider check before it looks the number up.

## Testing

`npm run test:carriers:live -- carriers/deppon`. Set `DEPPON_TRACKING_NUMBER` for a known
shipment and `DEPPON_UNKNOWN_NUMBER` for an unknown waybill.
