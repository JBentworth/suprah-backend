# Test drive agreements — API contract

Staff start a test drive agreement from a CRM lead or a Deal Desk deal. The car the customer came in on is copied from the lead, along with the customer's name and contact info. The customer opens a link, attaches a driver's license photo, and signs. Staff can add more cars later without a new signature.

License photos and the signed PDF are stored in the private bucket, the same way Deal Desk stores customer IDs. Public routes never return the license image.

This feature does not write to DealersCloud.

## How the lead vehicle is found

1. `lead.vehicleId`, when it still points at a live inventory unit in the org and the lead VIN/stock (if present) agree with that unit
2. Inventory match on `lead.vehicle.vin` (17-character VIN)
3. Inventory match on `lead.vehicle.stock`
4. The `lead.vehicle` snapshot (`year`, `make`, `model`, `vin`, `stock`, `trim`, `odometer`) even when inventory has no match

If none of those exist, start returns 409. Staff may pass `{ "vehicleId": "<inventory id>" }` to supply the car.

When starting from a Deal Desk deal, the deal vehicle is used first, then the linked lead.

## Auth

CRM routes: existing CRM auth (`crmAuth`) — `crm_token` cookie or `Authorization: Bearer <crm jwt>`.

Public routes: no auth. The 32-byte link token is the credential. A bad, expired, revoked, or cancelled token is the same 404.

## Staff routes

Base: `/api/crm/test-drive-agreements`

### `POST /from-lead/:leadId`

Body (optional): `{ "vehicleId": "..." }`

`201` when created, `200` when an open agreement for that lead is reused.

```json
{
  "success": true,
  "data": {
    "reused": false,
    "url": "https://www.suprah-app.com/test-drive/<token>",
    "token": "<token>",
    "agreement": { "id": "...", "status": "awaiting_customer", "leadId": "...", "dealId": null, "customer": {}, "vehicles": [], "license": null, "link": { "active": true, "url": "..." } }
  }
}
```

The raw token and URL are returned only when a link is minted.

### `POST /from-deal/:dealId`

Same shape. Starts from a Deal Desk deal and sets `dealId`.

### `GET /?leadId=&dealId=`

`{ "agreements": [ ... ] }`

### `GET /:id`

`{ "agreement": { ... } }` — license metadata only, never the storage key or image.

### `POST /:id/link`

Mints a new customer link for an unsigned agreement. Returns `{ agreement, url, token }`.

### `POST /:id/text`

Staff-attributed SMS of the customer link. Honors STOP. Rotates the link.

### `POST /:id/vehicles`

Body: `{ "vehicleId": "..." }` or `{ "vin": "..." }` or `{ "stockNumber": "..." }`. Optional `{ "confirmLicenseOnFile": true }`.

Adds a car to the same agreement, including after it is signed. Records `addedAt` and `addedBy`. Does not ask the customer to sign again. A new license photo is not required.

### `POST /:id/cancel`

Cancels an unsigned agreement and revokes the link.

### `GET /:id/license`

Streams the license photo to signed-in staff. `Cache-Control: private, no-store`.

### `GET /:id/pdf`

Streams the signed agreement PDF to signed-in staff.

## Deal Desk routes

Base: `/api/crm/deal-desk`

- `GET /deals/:id` also returns `testDriveAgreements`
- `GET /deals/:id/test-drive-agreements`
- `POST /deals/:id/test-drive-agreements/pull` — copies signed license + PDF onto the deal
- `POST /deals/:id/test-drive-agreements/:agreementId/attach`

When a deal is created from a lead, signed agreements for that lead are linked and the files are copied onto the deal as `drivers_license` and `other` documents.

## Public routes

Base: `/api/public/test-drive`

### `GET /:token`

```json
{
  "status": "awaiting_customer",
  "dealerName": "Action Auto",
  "customerFirstName": "Dana",
  "customerName": "Dana Cole",
  "vehicles": [{ "label": "2021 Toyota Camry #TD100", "year": "2021", "make": "Toyota", "model": "Camry", "stockNumber": "TD100" }],
  "licenseReceived": false,
  "signed": false,
  "needsLicense": true,
  "needsSignature": true,
  "agreementText": "Please attach a photo of your driver's license and sign. Everything else is already filled in."
}
```

### `POST /:token/license`

`multipart/form-data` field `file`. JPG, PNG, WEBP, or HEIC. Max 15 MB.

### `POST /:token/sign`

```json
{ "signatureDataUrl": "data:image/png;base64,..." }
```

The license photo must already be attached. Signer name is taken from the lead/deal. No other fields.
