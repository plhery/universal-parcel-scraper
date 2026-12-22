# PostNL fixtures

- `delivered.json`: `tracking-items` answer for a delivered international parcel, with a
  signature link the parser must drop. Constructed from the live shape (local
  times with a trailing `Z`, a numeric `status` code per event); the number
  and signature URL are synthetic.
