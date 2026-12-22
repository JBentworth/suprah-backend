# Test drive agreements — API contract

This backend matches the frontend contract in `suprah-frontend` `docs/test-drive-agreements-api.md`. Staff calls use CRM auth. Public calls use the signing token in the path. JSON uses `{ success, statusCode, data, message }`.

The signing token is stored as a SHA-256 hash for lookup and encrypted at rest with the existing Deal Desk PII key. Staff responses include `signingUrl` and `signingToken`. Public responses never include the token. Reopening an agreement returns the same link; it is not rotated.

## Status

`awaiting_signature` | `signed` | `expired` | `cancelled`

`expired` is returned when an unsigned agreement's link has expired or been revoked.

## Staff agreement

```ts
{
  id, status, leadId, dealId,
  customer: { firstName, lastName, email, phone },
  vehicles: [{ id, vehicleId, year, make, model, trim, stockNumber, vin, photoUrl, addedAt, addedBy, source }],
  license: { attached, uploadedAt, url, mime } | null,
  signature: { signedAt, url } | null,
  signingUrl, signingToken,
  agreementText, dealershipName, createdAt, signedAt, attachedToDeal
}
```

`vehicles[0]` is the car from the lead (`vehicleId`, then VIN, then stock, then the lead snapshot). Later cars use `source: 'staff'`.

## Staff routes

Base: `/api/crm/test-drive-agreements`

- `POST /from-lead/:leadId` → `{ agreement, reused }` and `url`
- `POST /from-deal/:dealId` → `{ agreement, reused }` and `url`
- `GET /:id` → `{ agreement }` including the same `signingUrl`
- `GET /api/crm/leads/:leadId/test-drive-agreements` → `{ agreements }` newest first
- `POST /:id/vehicles` body `{ vehicleId }` | `{ stockNumber }` | `{ vin }` → `{ agreement }`
- `POST /:id/send` (also `/ :id/text`) → `{ sent: true, url }`
- `GET /:id/license` and `GET /:id/signature` stream images to staff
- `GET /api/crm/deal-desk/deals/:dealId/test-drive-agreements` includes agreements for the deal's lead even when `dealId` was not set
- `POST /api/crm/deal-desk/deals/:dealId/test-drive-agreement/attach` body `{ agreementId }` → `{ deal, agreement }`

Attach is idempotent. Unsigned agreements return 400. The signed PDF is stored as `test_drive_agreement`. The license is stored as `drivers_license` unless the deal already has one.

## Public routes

Base: `/api/public/test-drive`

- `GET /:token`
- `POST /:token/license` multipart `file`
- `POST /:token/sign` `{ signatureDataUrl }`

Public payload:

```ts
{
  dealershipName, customerFirstName, customerName, status, agreementText,
  vehicles, licenseAttached, signedAt
}
```

Nothing is written to DealersCloud.
