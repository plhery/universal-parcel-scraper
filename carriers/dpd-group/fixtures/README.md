# DPD group fixtures

Every identifier, reference and timestamp is invented; `05300000000001` is a 14-digit number
that was never issued, and the business unit `016` stands for any unit whose network does not
claim what it sends. Each file is a guest-API `parcels/details` reply for Belgium's business
unit without a postcode, in the shape of a live reply.

- `in-transit.json`: a parcel in transit in Slovakia, where no unit answers for it, with two
  milestones and DPD's offset.
- `delivered.json`: a parcel collected from a pickup point in Slovakia in winter, with `+01:00`
  offsets.
