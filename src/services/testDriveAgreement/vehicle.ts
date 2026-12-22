/**
 * How a lead's "car they came in on" is found for a test drive agreement.
 *
 * Leads keep that car in two places:
 *   - lead.vehicleId — inventory Vehicle id when staff or intake tied the lead to a stock unit
 *   - lead.vehicle   — snapshot { year, make, model, vin, stock, trim, color?, odometer }
 *
 * Resolution order:
 *   1. lead.vehicleId, if it still points at a live inventory unit in this org
 *      and the lead's VIN/stock (when present) agree with that unit
 *   2. inventory match on lead.vehicle.vin (17-character VIN)
 *   3. inventory match on lead.vehicle.stock
 *   4. the lead.vehicle snapshot itself, even when inventory has no match
 */
import Vehicle from '../../models/Vehicle.model';

export interface AgreementVehicleSnapshot {
  vehicleId?: string;
  year?: string;
  make?: string;
  model?: string;
  trim?: string;
  vin?: string;
  stockNumber?: string;
  color?: string;
  mileage?: number;
  photoUrl?: string;
}

const text = (value: unknown, max: number): string | undefined => {
  const v = typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  return v ? v.slice(0, max) : undefined;
};

export function vinOf(value: unknown): string | undefined {
  const vin = String(value ?? '').toUpperCase().replace(/[^A-HJ-NPR-Z0-9]/g, '');
  return vin.length === 17 ? vin : undefined;
}

export function stockOf(value: unknown): string | undefined {
  const stock = String(value ?? '').trim().toUpperCase();
  return stock ? stock.slice(0, 40) : undefined;
}

export function mileageOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value);
  const match = String(value ?? '').match(/\d[\d,]*/);
  if (!match) return undefined;
  const n = Number(match[0].replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
}

export function vehicleLabel(vehicle: AgreementVehicleSnapshot | null | undefined): string {
  if (!vehicle) return '';
  const name = [vehicle.year, vehicle.make, vehicle.model, vehicle.trim].map((part) => String(part || '').trim()).filter(Boolean).join(' ');
  const stock = String(vehicle.stockNumber || '').trim();
  return [name, stock ? `#${stock}` : ''].filter(Boolean).join(' ');
}

export function snapshotFromInventory(vehicle: any): AgreementVehicleSnapshot {
  return compact({
    vehicleId: vehicle?._id ? String(vehicle._id) : undefined,
    year: text(vehicle?.year, 8),
    make: text(vehicle?.make, 60),
    model: text(vehicle?.modelName || vehicle?.model, 60),
    trim: text(vehicle?.trim, 80),
    vin: vinOf(vehicle?.vin),
    stockNumber: text(vehicle?.stockNumber, 40),
    color: text(vehicle?.exteriorColor || vehicle?.color, 40),
    mileage: mileageOf(vehicle?.mileage),
    photoUrl: text(Array.isArray(vehicle?.images) ? vehicle.images[0] : vehicle?.photoUrl, 500),
  });
}

export function snapshotFromLeadVehicle(leadVehicle: any): AgreementVehicleSnapshot {
  return compact({
    year: text(leadVehicle?.year, 8),
    make: text(leadVehicle?.make, 60),
    model: text(leadVehicle?.model, 60),
    trim: text(leadVehicle?.trim, 80),
    vin: vinOf(leadVehicle?.vin),
    stockNumber: text(leadVehicle?.stock, 40),
    mileage: mileageOf(leadVehicle?.odometer),
  });
}

export function snapshotFromDealVehicle(dealVehicle: any): AgreementVehicleSnapshot {
  return compact({
    year: text(dealVehicle?.year, 8),
    make: text(dealVehicle?.make, 60),
    model: text(dealVehicle?.model, 60),
    trim: text(dealVehicle?.trim, 80),
    vin: vinOf(dealVehicle?.vin),
    stockNumber: text(dealVehicle?.stockNumber, 40),
    color: text(dealVehicle?.color, 40),
    mileage: mileageOf(dealVehicle?.mileage),
  });
}

export function leadSnapshotAgreesWithInventory(leadVehicle: any, inventory: any): boolean {
  const leadVin = vinOf(leadVehicle?.vin);
  if (leadVin) return vinOf(inventory?.vin) === leadVin;
  const leadStock = stockOf(leadVehicle?.stock);
  if (leadStock) return stockOf(inventory?.stockNumber) === leadStock;
  return true;
}

export function sameAgreementVehicle(a: AgreementVehicleSnapshot, b: AgreementVehicleSnapshot): boolean {
  if (a.vehicleId && b.vehicleId && a.vehicleId === b.vehicleId) return true;
  if (a.vin && b.vin && a.vin === b.vin) return true;
  if (a.stockNumber && b.stockNumber && stockOf(a.stockNumber) === stockOf(b.stockNumber)) return true;
  return false;
}

export function hasVehicleIdentity(vehicle: AgreementVehicleSnapshot | null | undefined): boolean {
  if (!vehicle) return false;
  return !!(vehicle.vehicleId || vehicle.vin || vehicle.stockNumber || (vehicle.year && vehicle.make && vehicle.model) || (vehicle.make && vehicle.model));
}

function compact(obj: AgreementVehicleSnapshot): AgreementVehicleSnapshot {
  const out: AgreementVehicleSnapshot = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== '') (out as any)[k] = v;
  }
  return out;
}

const INVENTORY_FIELDS = 'vin year make modelName trim exteriorColor stockNumber mileage images';

export async function findInventoryVehicle(
  organizationId: string,
  query: { vehicleId?: unknown; vin?: unknown; stockNumber?: unknown },
): Promise<any | null> {
  const live = { organizationId, isDeleted: { $ne: true } };
  if (query.vehicleId && String(query.vehicleId).trim()) {
    const byId = await Vehicle.findOne({ _id: String(query.vehicleId), ...live }).select(INVENTORY_FIELDS).lean();
    if (byId) return byId;
  }
  const vin = vinOf(query.vin);
  if (vin) {
    const byVin = await Vehicle.findOne({ vin, ...live }).select(INVENTORY_FIELDS).lean();
    if (byVin) return byVin;
  }
  const stock = String(query.stockNumber ?? '').trim();
  if (stock) {
    const byStock = await Vehicle.findOne({
      stockNumber: new RegExp(`^${stock.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      ...live,
    })
      .select(INVENTORY_FIELDS)
      .lean();
    if (byStock) return byStock;
  }
  return null;
}

export async function resolveLeadCameInVehicle(organizationId: string, lead: any): Promise<AgreementVehicleSnapshot | null> {
  const leadVehicle = lead?.vehicle || {};
  if (lead?.vehicleId) {
    const linked = await findInventoryVehicle(organizationId, { vehicleId: lead.vehicleId });
    if (linked && leadSnapshotAgreesWithInventory(leadVehicle, linked)) {
      return snapshotFromInventory(linked);
    }
  }
  const byVin = vinOf(leadVehicle.vin) ? await findInventoryVehicle(organizationId, { vin: leadVehicle.vin }) : null;
  if (byVin) return snapshotFromInventory(byVin);
  const byStock = stockOf(leadVehicle.stock) ? await findInventoryVehicle(organizationId, { stockNumber: leadVehicle.stock }) : null;
  if (byStock) return snapshotFromInventory(byStock);
  const snapshot = snapshotFromLeadVehicle(leadVehicle);
  if (lead?.vehicleId && !snapshot.vehicleId) snapshot.vehicleId = String(lead.vehicleId);
  return hasVehicleIdentity(snapshot) ? snapshot : null;
}

export async function resolveDealVehicle(organizationId: string, dealVehicle: any): Promise<AgreementVehicleSnapshot | null> {
  const snapshot = snapshotFromDealVehicle(dealVehicle);
  const inventory = await findInventoryVehicle(organizationId, {
    vin: snapshot.vin,
    stockNumber: snapshot.stockNumber,
  });
  if (inventory) return snapshotFromInventory(inventory);
  return hasVehicleIdentity(snapshot) ? snapshot : null;
}

export async function resolveStaffVehicle(
  organizationId: string,
  input: { vehicleId?: unknown; vin?: unknown; stockNumber?: unknown },
): Promise<AgreementVehicleSnapshot | null> {
  const inventory = await findInventoryVehicle(organizationId, input);
  return inventory ? snapshotFromInventory(inventory) : null;
}
