import { db } from "../db/client.js";

export interface Tenant {
  name: string;
  address_line1: string | null;
  address_line2: string | null;
  tagline: string | null;
  gst_no: string | null;
  /** Data URL (image/png;base64,...) of the outlet's existing UPI/payment QR code — shown as-is
   *  on the attendant/billing/cashier screens for "upi" payments when there's no `upi_id`; no
   *  gateway integration, the attendant/cashier confirm receipt manually. Set once in Settings. */
  payment_qr_code: string | null;
  /** The outlet's UPI ID (name@bank). When set, those screens make a QR code per sale with the
   *  amount in it instead. */
  upi_id: string | null;
}

/** `upi_id` left out keeps the one on file, so a caller that doesn't know it can't wipe it. */
export type TenantInput = Omit<Tenant, "upi_id"> & { upi_id?: string | null };

export const tenantsRepo = {
  get(): Tenant {
    return db
      .prepare("SELECT name, address_line1, address_line2, tagline, gst_no, payment_qr_code, upi_id FROM tenants WHERE id = 1")
      .get() as unknown as Tenant;
  },

  update(input: TenantInput): Tenant {
    db.prepare(
      "UPDATE tenants SET name = ?, address_line1 = ?, address_line2 = ?, tagline = ?, gst_no = ?, payment_qr_code = ?, upi_id = CASE WHEN ? THEN ? ELSE upi_id END WHERE id = 1",
    ).run(
      input.name,
      input.address_line1 ?? null,
      input.address_line2 ?? null,
      input.tagline ?? null,
      input.gst_no ?? null,
      input.payment_qr_code ?? null,
      input.upi_id === undefined ? 0 : 1,
      input.upi_id ?? null,
    );
    return tenantsRepo.get();
  },
};
