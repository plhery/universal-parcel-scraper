# LBC Express

Tracks Philippine LBC shipments through the Android app's guest SOAP API. Domestic waybills have twelve digits, and only those suggest LBC; the tracker also answers for ten-, eleven- and fourteen-digit numbers, which many carriers share, so LBC tracks them when the caller names it. The shared subscription key is included, so no account or browser setup is needed for this tier.

The optional TRAWL service recovers from a refused key, transport failure or inconclusive mobile response. It opens the public tracking page through the page's own `tracking-number` link, whose script posts a `track_package` request to WordPress's `admin-ajax.php` with a nonce from the page, and reads that request's reply. Only the page's request for the whole number is read. The reply is the app service's result copied into JSON, so all paths read the same scans the same way. The request also answers over plain HTTP with the nonce and cookies of a fetched tracking page. Rate limits and malformed or mismatched replies end the lookup.

The mobile gateway's explicit [Cloudflare origin error](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1000/) is a transport failure, including when it arrives with HTTP 403. It does not establish key rejection.

TRAWL binds the page's main-frame POST to the complete tracking number, decodes its compressed reply and retains the bounded response sequence. An earlier refusal can recover through the page's automatic verification; a later refusal or mismatched identity cannot be hidden by an older success. The capture returns selected shipment and scan fields, with the consignee's name and the scans' own words, and without contacts, nonces, cookies or the rendered page.

A configured local Chromium remains available after the service. That local context is fresh for each lookup. The browser completes the website's automatic JavaScript protection; verification and automatic retries remain inside the lookup budget. The result must name the requested number before any history is projected. A remittance number's answer and empty history are inconclusive in all paths: neither establishes that a parcel is missing.

All retrieval paths supply local scan clocks without offsets; they stay in `local_time`. No retrieval path invents an update or delivery instant. History is current first, exact duplicate rows are removed, and the name in a delivered-to, released-to or claimed-by row is who signed for the parcel. A scan takes its branch's town and province as its location; a forwarding scan carries its destination's, so it gets none. Capped histories stay partial for enabled provider enrichment. Status code 0 covers several kinds of scan, so its stage comes from LBC's wording. Scans stored without a town, or with a representative's name, keep their identity when they gain the town or lose the name.

## Mobile app

The [Android app](https://play.google.com/store/apps/details?id=com.lbcexpress.lbcapp)
`com.lbcexpress.lbcapp` tracks guests without a browser. It posts a
SOAP 1.1 `LBCTrackAndTrace` envelope (namespace `http://tempuri.org/`, one
`TrackingNo` element) to `https://lbcapigateway.lbcapps.com/lbctrackingapi2/v2`.
Use `Content-Type: text/xml; charset=utf-8`, SOAP action
`http://tempuri.org/LBCTrackAndTrace`, and the subscription key in `lbcOAKey`.

The app obtains `lbcTrackAndTraceOAKey` from Firebase Remote Config. Its packaged
Firebase configuration identifies the project and app; the standard
[Firebase installation](https://github.com/firebase/firebase-android-sdk/blob/main/firebase-installations/src/main/java/com/google/firebase/installations/remote/FirebaseInstallationServiceClient.java)
and [Remote Config fetch](https://github.com/firebase/firebase-android-sdk/blob/main/firebase-config/src/main/java/com/google/firebase/remoteconfig/internal/ConfigFetchHttpClient.java)
requests retrieve that parameter for a guest installation. No LBC account or
browser session is required. Issued installation tokens stay outside the repository;
the shared tracking key is included with the maintainer's approval.

The HTTPS gateway accepts the retrieved key without a browser. Its XML result supplies
`TrackingDetails/TrackingNo` and individual `TrackingHistory` scans, including
separate local date and time fields without a UTC offset. The consignee's name is
read; the sender's address and the scans' remarks are not. The service also recognizes remittance identifiers;
that response is not evidence that a parcel is missing. The adapter uses the
included key rather than registering an installation for each lookup. A revoked
key needs a new release; browser retrieval remains available.

## Requirements

`FLARESOLVERR_URL` enables service recovery; the TRAWL image must include LBC decoded capture. `TRACKING_CHROMIUM_PATH` enables local Chromium recovery. Automatic key refresh, estimates and pickup points are not implemented. Provide `LBC_TRACKING_NUMBER` outside Git for a positive live lookup.

`npm run test:carriers:live -- carriers/lbc-express`
