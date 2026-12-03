# ServiPost fixtures

- `page.html`: the tracking page as it opens, with the form's Livewire state; its CSRF token is replaced
  with a placeholder.
- `not-found.json`: the form's update for `ZZ0000000001`, an invented code.
- `found.json`: synthetic, the same update with a status the page could show, its colour and the code
  `SP2026030200001` in place of the not-found status and code.
