# Deal Desk — DealersCloud Contracted alert

Alert only. Matching a contracted DealersCloud deal does **not** change the Suprah stage, does **not** write to DealersCloud, and does **not** text the customer.

## What Suprah already reads from DealersCloud

| Source | What it contains | Deal / contract status? |
| --- | --- | --- |
| Inventory FTP / feed sync (`DealerCloud.txt`) | Vehicle VIN, stock, sold/archived | No. A missing VIN is not a contracted deal, and there is no DC deal # or lender. |
| Credit-app ADF email | Prospect / application identity | No. Creates or updates a lead and a Draft deal. |
| Send to DealersCloud handoff | Clerk entry sheet; staff may later type a DC deal id | No status pull. The server never calls DealersCloud. |
| `dcDealNumber` on Signed | Number staff type when marking Signed | Recorded after the fact. Not a live DC status read. |

Missing for a live Contracted flag:

1. A read-only DealersCloud deals API, export, or sync that returns deal status by VIN or by customer.
2. Stored contracted rows with DC deal number, lender, VIN, and customer name plus phone or email.
3. A scheduled import that refreshes those rows. Nothing in this repo polls DealersCloud for deal status.

## Flag

`dcContractedAlert` is on `GET /deals` summaries, `GET /deals/:id` detail, and `deal:upsert` queue cards.

It is set only when the Suprah deal is Draft or an open desk stage, and a stored snapshot with status `Contracted` matches:

- the deal VIN, or
- customer first + last name **and** (phone or email)

```json
{
  "dcContractedAlert": {
    "contracted": true,
    "dcDealNumber": 919438,
    "lender": "MACU",
    "matchedBy": "vin",
    "status": "Contracted",
    "contractedAt": "2026-12-21T18:00:00.000Z",
    "vin": "1HGCM82633A004352",
    "customerName": "Alex Zickella",
    "message": "DealersCloud #919438 is Contracted with MACU. This Suprah deal is still open."
  }
}
```

`null` means no match, including when no snapshots have been fed yet.

## Feeding the flag later

`upsertDcContractedSnapshots(organizationId, rows)` writes local `dealdesk_dc_contracted` rows. A future read-only import should call that. List and detail already match against the collection.

## Signed requires a Finance Manager

`POST /deals/:id/stage` with `to: "signed"` and `POST /deals/:id/undo-funded` return **400** `Assign a finance manager before marking this deal Signed.` unless `deal.financeManager.id` is set. The check lives in `transition()`, so every path that sets Signed is covered.
