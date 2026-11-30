import { z } from "zod";

const optionalText = z
  .string()
  .trim()
  .optional()
  .or(z.literal(""))
  .transform((v) => (v ? v : undefined));

export const purchaseItemSchema = z.object({
  partId: z.string().min(1, "Chagua product"),
  quantity: z.coerce.number().int().positive("Weka quantity zaidi ya 0"),
  unitCost: z.coerce.number().positive("Weka unit cost zaidi ya 0"),
});
export type PurchaseItemInput = z.infer<typeof purchaseItemSchema>;

/** A discount the supplier gave on the whole purchase (e.g. bulk/loyalty), not per item — never
 * negative, and never more than the items total (checked against the actual item total in
 * createCreditPurchase/updatePurchase, since that total isn't known until the items are parsed
 * too). Optional: a purchase with no discount just omits it. */
const discountField = z.coerce.number().min(0, "Isiwe hasi").optional();

export const creditPurchaseSchema = z.object({
  supplierName: z.string().trim().min(1, "Weka jina la supplier"),
  supplierPhone: optionalText,
  branchId: z.string().min(1, "Chagua branch"),
  purchaseDate: optionalText,
  dueDate: optionalText,
  notes: optionalText,
  discount: discountField,
  items: z.array(purchaseItemSchema).min(1, "Ongeza item angalau moja"),
});
export type CreditPurchaseInput = z.infer<typeof creditPurchaseSchema>;

/** Editing a purchase only touches its due date, notes, discount, and items — supplier and
 * branch stay fixed (changing either would mean reversing effects against one party/store and
 * reapplying against another, which is exactly what Delete + a new Credit Purchase already
 * does). */
export const editPurchaseSchema = z.object({
  dueDate: optionalText,
  notes: optionalText,
  discount: discountField,
  items: z.array(purchaseItemSchema).min(1, "Ongeza item angalau moja"),
});
export type EditPurchaseInput = z.infer<typeof editPurchaseSchema>;
