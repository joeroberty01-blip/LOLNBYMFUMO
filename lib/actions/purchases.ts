"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  creditPurchaseSchema,
  editPurchaseSchema,
  type CreditPurchaseInput,
  type EditPurchaseInput,
} from "@/lib/validators/purchases";
import { getPurchaseDetail, type PurchaseDetail } from "@/lib/data/purchases";
import { logAudit } from "@/lib/audit";

type ActionResult = { success: true; purchaseId: string } | { success: false; error: string };

async function requireAdmin() {
  const session = await auth();
  if (!session || session.user.role !== "ADMIN") {
    throw new Error("Huna ruhusa ya kufanya hili");
  }
  return session;
}

/** Sales staff can record and edit a credit purchase too (receiving stock on the floor is
 * routine counter work) — reversing one (deletePurchase) stays admin-only below. The item
 * picker's parts list has its costPrice zeroed out for them before it ever reaches the client
 * (see app/dashboard/admin/purchases/page.tsx), so this form never auto-fills or exposes the
 * catalogue buying price — they type what was actually paid on this purchase. */
async function requireStaffOrAdmin() {
  const session = await auth();
  const isApprovedSalesStaff =
    session?.user.role === "SALES_STAFF" && session.user.status === "APPROVED";
  const isAdmin = session?.user.role === "ADMIN";
  if (!session || (!isAdmin && !isApprovedSalesStaff)) {
    throw new Error("Huna ruhusa ya kufanya hili");
  }
  return session;
}

/**
 * Records stock bought from a supplier on credit: adds each item's quantity to that store's
 * Inventory (creating the row if it doesn't exist yet) and adds the purchase total to the
 * supplier's balance — the same balance the existing "Record Payment" flow pays down. Nothing
 * here creates an Expense; that only happens when the debt is actually paid (recordSupplierPayment
 * in lib/actions/suppliers.ts), matching how Expenses represent money that has actually left
 * the business, not money owed.
 */
export async function createCreditPurchase(input: CreditPurchaseInput): Promise<ActionResult> {
  let session;
  try {
    session = await requireStaffOrAdmin();
  } catch (e) {
    return { success: false, error: (e as Error).message };
  }

  const parsed = creditPurchaseSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Data si sahihi" };
  }
  const { supplierName, supplierPhone, branchId, purchaseDate, dueDate, notes, discount, items } =
    parsed.data;

  const branch = await prisma.branch.findUnique({ where: { id: branchId } });
  if (!branch) return { success: false, error: "Branch haipo" };

  const partIds = items.map((i) => i.partId);
  const parts = await prisma.part.findMany({ where: { id: { in: partIds } }, select: { id: true } });
  if (parts.length !== new Set(partIds).size) {
    return { success: false, error: "Baadhi ya products hazipo tena" };
  }

  const itemsTotal = items.reduce((sum, it) => sum + it.quantity * it.unitCost, 0);
  const discountAmount = discount ?? 0;
  if (discountAmount > itemsTotal) {
    return { success: false, error: "Discount haiwezi kuzidi jumla ya items" };
  }
  const total = itemsTotal - discountAmount;

  try {
    const purchaseId = await prisma.$transaction(async (tx) => {
      const existingSupplier = await tx.supplier.findFirst({
        where: { name: { equals: supplierName, mode: "insensitive" } },
      });

      const supplier = existingSupplier
        ? existingSupplier.phone
          ? existingSupplier
          : await tx.supplier.update({
              where: { id: existingSupplier.id },
              data: { phone: supplierPhone ?? existingSupplier.phone },
            })
        : await tx.supplier.create({
            data: { name: supplierName, phone: supplierPhone ?? null, balance: 0 },
          });

      const purchase = await tx.purchase.create({
        data: {
          supplierId: supplier.id,
          branchId,
          userId: session.user.id,
          total,
          discount: discountAmount,
          createdAt: purchaseDate ? new Date(`${purchaseDate}T00:00:00`) : undefined,
          dueDate: dueDate ? new Date(`${dueDate}T00:00:00`) : null,
          notes: notes ?? null,
          items: {
            create: items.map((it) => ({
              partId: it.partId,
              quantity: it.quantity,
              unitPrice: it.unitCost,
            })),
          },
        },
      });

      for (const item of items) {
        await tx.inventory.upsert({
          where: { partId_branchId: { partId: item.partId, branchId } },
          update: { quantity: { increment: item.quantity } },
          create: { partId: item.partId, branchId, quantity: item.quantity },
        });
      }

      await tx.supplier.update({
        where: { id: supplier.id },
        data: { balance: { increment: total } },
      });

      await logAudit(tx, {
        userId: session.user.id,
        action: "PURCHASE_CREATED",
        entityType: "Purchase",
        entityId: purchase.id,
        metadata: { supplierId: supplier.id, branchId, total, discount: discountAmount, items: items.length },
      });

      return purchase.id;
    });

    revalidatePath("/dashboard/admin/suppliers");
    revalidatePath("/dashboard/admin/parts");
    revalidatePath("/dashboard/admin/purchases");
    revalidatePath("/dashboard/admin");
    return { success: true, purchaseId };
  } catch (e) {
    return { success: false, error: (e as Error).message || "Imeshindikana kuandika purchase" };
  }
}

type SimpleResult = { success: true } | { success: false; error: string };

export async function getPurchaseDetailForView(purchaseId: string): Promise<PurchaseDetail | null> {
  try {
    await requireStaffOrAdmin();
  } catch {
    return null;
  }
  return getPurchaseDetail(purchaseId);
}

/**
 * Edits a purchase's due date, notes, and items. Supplier and branch cannot be changed here (see
 * editPurchaseSchema). Reverses the purchase's old inventory/supplier-balance effects and
 * reapplies the new ones inside one transaction, then swaps out the PurchaseItems — same
 * reverse-then-reapply shape as createCreditPurchase + deletePurchase combined.
 */
export async function updatePurchase(
  purchaseId: string,
  input: EditPurchaseInput
): Promise<SimpleResult> {
  let session;
  try {
    session = await requireStaffOrAdmin();
  } catch (e) {
    return { success: false, error: (e as Error).message };
  }

  const parsed = editPurchaseSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Data si sahihi" };
  }
  const { dueDate, notes, discount, items } = parsed.data;

  const purchase = await prisma.purchase.findUnique({ where: { id: purchaseId }, include: { items: true } });
  if (!purchase) return { success: false, error: "Purchase haipo" };

  const partIds = items.map((i) => i.partId);
  const parts = await prisma.part.findMany({ where: { id: { in: partIds } }, select: { id: true } });
  if (parts.length !== new Set(partIds).size) {
    return { success: false, error: "Baadhi ya products hazipo tena" };
  }

  const newItemsTotal = items.reduce((sum, it) => sum + it.quantity * it.unitCost, 0);
  const newDiscount = discount ?? 0;
  if (newDiscount > newItemsTotal) {
    return { success: false, error: "Discount haiwezi kuzidi jumla ya items" };
  }
  const newTotal = newItemsTotal - newDiscount;

  // Reversing-and-reapplying the total (below) keeps the supplier's overall balance correct no
  // matter what -- but if a payment was already recorded specifically against THIS purchase
  // (PayInvoicesButton's per-purchase allocation), shrinking the total below what that payment
  // already covers would make this one purchase look overpaid/negative wherever its own
  // remaining balance is shown (e.g. getOpenPurchasesForSupplier). Block that rather than let it
  // through silently.
  const allocatedCents = await prisma.supplierPayment.aggregate({
    where: { purchaseId },
    _sum: { amount: true },
  });
  const allocatedTotal = allocatedCents._sum.amount?.toNumber() ?? 0;
  if (newTotal < allocatedTotal) {
    return {
      success: false,
      error: `Total mpya (${newTotal}) haiwezi kuwa chini ya kiasi kilichokwisha kulipwa dhidi ya purchase hii (${allocatedTotal}).`,
    };
  }

  try {
    await prisma.$transaction(async (tx) => {
      for (const item of purchase.items) {
        await tx.inventory.upsert({
          where: { partId_branchId: { partId: item.partId, branchId: purchase.branchId } },
          update: { quantity: { decrement: item.quantity } },
          create: { partId: item.partId, branchId: purchase.branchId, quantity: -item.quantity },
        });
      }
      await tx.supplier.update({
        where: { id: purchase.supplierId },
        data: { balance: { decrement: purchase.total } },
      });

      await tx.purchaseItem.deleteMany({ where: { purchaseId } });
      await tx.purchase.update({
        where: { id: purchaseId },
        data: {
          total: newTotal,
          discount: newDiscount,
          dueDate: dueDate ? new Date(`${dueDate}T00:00:00`) : null,
          notes: notes ?? null,
          items: {
            create: items.map((it) => ({
              partId: it.partId,
              quantity: it.quantity,
              unitPrice: it.unitCost,
            })),
          },
        },
      });

      for (const item of items) {
        await tx.inventory.upsert({
          where: { partId_branchId: { partId: item.partId, branchId: purchase.branchId } },
          update: { quantity: { increment: item.quantity } },
          create: { partId: item.partId, branchId: purchase.branchId, quantity: item.quantity },
        });
      }
      await tx.supplier.update({
        where: { id: purchase.supplierId },
        data: { balance: { increment: newTotal } },
      });

      await logAudit(tx, {
        userId: session.user.id,
        action: "PURCHASE_UPDATED",
        entityType: "Purchase",
        entityId: purchaseId,
        metadata: {
          supplierId: purchase.supplierId,
          branchId: purchase.branchId,
          total: newTotal,
          discount: newDiscount,
        },
      });
    });
  } catch (e) {
    return { success: false, error: (e as Error).message || "Imeshindikana kuhariri purchase" };
  }

  revalidatePath("/dashboard/admin/suppliers");
  revalidatePath("/dashboard/admin/parts");
  revalidatePath("/dashboard/admin/purchases");
  revalidatePath("/dashboard/admin");
  return { success: true };
}

/**
 * Fully reverses a credit purchase: takes back each item's quantity from that store's Inventory
 * and takes the total back off the supplier's balance, then deletes the Purchase (its
 * PurchaseItems cascade). This is the "delete" action on the Credit Purchases list — it can push
 * Inventory negative if the stock was already partly sold, which is allowed (same as everywhere
 * else negative inventory is tolerated in this app).
 */
export async function deletePurchase(purchaseId: string): Promise<SimpleResult> {
  let session;
  try {
    session = await requireAdmin();
  } catch (e) {
    return { success: false, error: (e as Error).message };
  }

  const purchase = await prisma.purchase.findUnique({
    where: { id: purchaseId },
    include: { items: true },
  });
  if (!purchase) return { success: false, error: "Purchase haipo" };

  // A payment recorded specifically against this purchase (PayInvoicesButton's per-purchase
  // allocation) already reduced the supplier's balance once. Deleting the purchase anyway would
  // subtract its full total a second time (pushing balance artificially negative) AND orphan the
  // payment -- its purchaseId is nullable with ON DELETE SET NULL, so it would silently become an
  // unallocated lump sum that settles against a DIFFERENT purchase of this supplier instead. Must
  // be reversed first (deleteSupplierPayment in lib/actions/suppliers.ts), not deleted alongside it.
  const allocatedPayment = await prisma.supplierPayment.findFirst({ where: { purchaseId } });
  if (allocatedPayment) {
    return {
      success: false,
      error:
        "Purchase hii ina malipo yaliyorekodiwa dhidi yake — rudisha (reverse) malipo hayo kwanza kabla ya kuifuta purchase.",
    };
  }

  try {
    await prisma.$transaction(async (tx) => {
      for (const item of purchase.items) {
        await tx.inventory.upsert({
          where: { partId_branchId: { partId: item.partId, branchId: purchase.branchId } },
          update: { quantity: { decrement: item.quantity } },
          create: { partId: item.partId, branchId: purchase.branchId, quantity: -item.quantity },
        });
      }

      await tx.supplier.update({
        where: { id: purchase.supplierId },
        data: { balance: { decrement: purchase.total } },
      });

      await logAudit(tx, {
        userId: session.user.id,
        action: "PURCHASE_DELETED",
        entityType: "Purchase",
        entityId: purchaseId,
        metadata: {
          supplierId: purchase.supplierId,
          branchId: purchase.branchId,
          total: purchase.total.toNumber(),
        },
      });

      await tx.purchase.delete({ where: { id: purchaseId } });
    });
  } catch (e) {
    return { success: false, error: (e as Error).message || "Imeshindikana kufuta purchase" };
  }

  revalidatePath("/dashboard/admin/suppliers");
  revalidatePath("/dashboard/admin/parts");
  revalidatePath("/dashboard/admin/purchases");
  revalidatePath("/dashboard/admin");
  return { success: true };
}
