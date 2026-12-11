import { receiptsRepo, type Receipt, type ReceiptInput } from "../repositories/receipts.js";
import { openingBalancesRepo, type OpeningBalance } from "../repositories/openingBalances.js";
import { customersRepo } from "../repositories/customers.js";
import { db } from "../db/client.js";
import { planSettlement, saveSettlements, type SettlementPlan } from "./dailyCredit.js";

/** Records a customer payment (legacy RECEIPTS) and reduces their running due amount by the
 *  amount collected. `service_charge` is stored for record-keeping only — not applied to the
 *  due amount, since the legacy SC_AMT semantics (bounced-cheque fee vs. collection charge)
 *  aren't pinned down; revisit if that turns out to matter. */
export function recordReceipt(input: ReceiptInput): Receipt {
  return recordReceiptWithSettlement(input).receipt;
}

/**
 * recordReceipt, and for a Daily Creditor the bills it settles (services/dailyCredit.ts): the
 * bills in `billNos` first, then the oldest open ones. The receipt, the due amount and the
 * settlements are saved together or not at all.
 */
export function recordReceiptWithSettlement(
  input: ReceiptInput,
  billNos: number[] = [],
): { receipt: Receipt; settlement: SettlementPlan | null } {
  const customer = customersRepo.get(input.customer_code);
  if (!customer) throw new Error(`Unknown customer code: ${input.customer_code}`);
  if (!(input.amount > 0)) throw new Error("Receipt amount must be positive");
  if (customer.customer_category !== "daily" && billNos.length > 0) {
    throw new Error(`${customer.code} isn't a Daily Creditor, so payments aren't matched to bills`);
  }
  const settlement = customer.customer_category === "daily" ? planSettlement(customer, input.amount, billNos) : null;

  // A savepoint works on its own or inside a caller's transaction (an import, say).
  db.exec("SAVEPOINT record_receipt");
  try {
    const receipt = receiptsRepo.create(input);
    customersRepo.adjustDueAmount(input.customer_code, -input.amount);
    if (settlement) saveSettlements(receipt.rec_no, settlement);
    db.exec("RELEASE record_receipt");
    return { receipt, settlement };
  } catch (err) {
    db.exec("ROLLBACK TO record_receipt");
    db.exec("RELEASE record_receipt");
    throw err;
  }
}

/** Sets a customer's opening balance (legacy OP_BAL) as of a date and establishes it as the
 *  customer's current due amount — intended as a one-time starting point (onboarding/
 *  migration), not a running adjustment. */
export function setOpeningBalance(input: OpeningBalance): OpeningBalance {
  const customer = customersRepo.get(input.customer_code);
  if (!customer) throw new Error(`Unknown customer code: ${input.customer_code}`);

  const balance = openingBalancesRepo.set(input);
  customersRepo.setDueAmount(input.customer_code, input.op_balance);
  return balance;
}
