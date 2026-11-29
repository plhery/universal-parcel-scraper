# Fixtures

Bovo's tracking page at `/kargo-takip?tracking_number={number}`, without its styles and icons: the
number in the header, the sender, the recipient's masked name, the partner's logo and link, and the
script whose `movesData` lists the movements newest first.

- `delivered-hepsijet.html`: the reply to the archived public sample, delivered by HepsiJet, whose
  link carries the number with BVO in front.
- `returned-aras.html`: the reply to a public sample Aras Kargo carried and returned to the shop.
- `delivered-bir-gunde.html`: the reply to a public sample Bir Günde Kargo delivered after a return
  began, with an empty taker and Bir Günde Kargo's page embedded.
- `picked-up.html`: the archived capture of the first sample, collected from the shop, with no
  partner link yet.
- `not-found.html`: the notice for a number the tracker does not know.

The recipient's and taker's masked names, Bovo's account at Aras and Cloudflare's request ids are
replaced. The not-found page is synthetic, under a made-up number of letters.
