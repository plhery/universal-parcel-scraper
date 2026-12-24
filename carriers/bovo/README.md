# Bovo

Bovo (BOVO Teknoloji) is a Turkish e-commerce delivery organiser. It collects parcels from shops
such as Karaca and Denebunu, picks a carrier for each, such as HepsiJet, Aras Kargo or Bir Günde
Kargo, and follows the parcel under its own ten-digit number on its tracking page.

## Retrieval

1. `direct`: the adapter opens `panel.bovo.com.tr/kargo-takip?tracking_number={number}`, the page
   the tracker's form opens, without a session or CAPTCHA.
2. `retry`: a read that fails to reach the site, or hangs, is sent once more.

The page names the number in its header and again in its script, and is kept only when both are
the whole number asked. The script's `movesData` holds the movements newest first, each a title,
a date and a minute without a zone; they are kept as Istanbul wall clocks. Bovo writes the same
titles whichever carrier has the parcel. Two movements of one minute keep the page's order.

An unknown number gets the header and the notice "Böyle bir gönderi numarası bulunmamaktadır.",
which reads as not found. Every page carries Cloudflare's background script, so that alone is no
challenge; a challenge page, a refusal, maintenance, rate limits and a page in another layout keep
their own kinds.

## Partners

The page's "Taşıyıcının Sitesine Git" link opens the partner's tracking. The partner and its number
are named only when the link is one catalog carrier's and opens a number of its own: HepsiJet's
carries Bovo's number with BVO in front, Bir Günde Kargo's its own barcode. Aras's link carries
Bovo's number under Bovo's customer account at Aras rather than an Aras number, so it names no
partner. The partner's logo is not read: without the link there is no number to follow.

## Sender and recipient

The page names the shop that sent the parcel (`sender_name`). It masks the recipient's name, which
is kept as given (`receiver_name`). The delivery title is kept as the page words it, with the masked
name of whoever took the parcel, also read as `signed_by`.

## Numbers

Bovo's numbers are ten digits, which many carriers share, and its tracker answers numbers from a
dense range, so no detection rule offers Bovo and it is never asked to recognize a number. It
answers explicit selection and links to its tracking page.

## Testing

```sh
npm run test:carriers:live -- carriers/bovo
```

`BOVO_TRACKING_NUMBER` replaces the public sample. The not-found check runs only when
`BOVO_UNKNOWN_NUMBER` gives a number Bovo does not know, since a made-up one can be a stranger's
parcel.
