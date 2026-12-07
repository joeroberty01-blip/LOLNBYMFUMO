"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { PurchaseRow } from "@/lib/data/purchases";
import type { PartLite } from "@/lib/data/parts";
import { deletePurchase } from "@/lib/actions/purchases";
import { useTranslations } from "@/lib/i18n/I18nProvider";
import { Table, THead, THeadRow, Th, TBody, Tr, Td } from "@/components/ui/Table";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PurchaseDetailModal } from "@/components/admin/PurchaseDetailModal";
import { EditPurchaseModal } from "@/components/admin/EditPurchaseModal";

const currency = new Intl.NumberFormat("sw-TZ", { maximumFractionDigits: 0 });

export function PurchasesTable({
  rows,
  parts,
  isAdmin = true,
}: {
  rows: PurchaseRow[];
  parts: PartLite[];
  /** Sales staff get this table too, minus reversing (deleting) a purchase — that stays
   * admin-only, same split as elsewhere. */
  isAdmin?: boolean;
}) {
  const t = useTranslations();
  const router = useRouter();
  const [viewing, setViewing] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PurchaseRow | null>(null);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function confirmDelete() {
    if (!pendingDelete) return;
    const id = pendingDelete.id;
    setError(null);
    startTransition(async () => {
      const result = await deletePurchase(id);
      if (!result.success) {
        setPendingDelete(null);
        setError(result.error);
        return;
      }
      setPendingDelete(null);
      router.refresh();
    });
  }

  if (rows.length === 0) {
    return <EmptyState title={t.adminCatalog.purchases.empty} />;
  }

  return (
    <>
      {error && <p className="mb-3 text-sm text-danger">{error}</p>}
      <Table>
        <THead>
          <THeadRow>
            <Th>{t.common.date}</Th>
            <Th>{t.adminCatalog.purchases.supplierName}</Th>
            <Th>{t.adminCatalog.purchases.branch}</Th>
            <Th className="text-right">{t.adminCatalog.purchases.itemsReceived}</Th>
            <Th className="text-right">{t.adminCatalog.purchases.discount}</Th>
            <Th className="text-right">{t.common.total}</Th>
            <Th>{t.adminCatalog.purchases.dueDate}</Th>
            <Th>{t.adminCatalog.purchases.notes}</Th>
            <Th>{t.common.actions}</Th>
          </THeadRow>
        </THead>
        <TBody>
          {rows.map((r, i) => (
            <Tr key={r.id} index={i}>
              <Td className="text-secondary">{r.createdAt.toLocaleDateString("sw-TZ")}</Td>
              <Td className="font-medium text-primary">{r.supplierName}</Td>
              <Td>{r.branchName}</Td>
              <Td className="text-right tabular-nums">{r.itemCount}</Td>
              <Td className="text-right tabular-nums">
                {r.discount > 0 ? currency.format(r.discount) : "—"}
              </Td>
              <Td className="text-right tabular-nums">{currency.format(r.total)}</Td>
              <Td className="text-secondary">
                {r.dueDate ? r.dueDate.toLocaleDateString("sw-TZ") : "—"}
              </Td>
              <Td className="max-w-[200px] truncate text-secondary">{r.notes ?? "—"}</Td>
              <Td>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="secondary" onClick={() => setViewing(r.id)}>
                    {t.common.view}
                  </Button>
                  <Button type="button" variant="secondary" onClick={() => setEditingId(r.id)}>
                    {t.common.edit}
                  </Button>
                  {isAdmin && (
                    <Button
                      type="button"
                      variant="danger"
                      disabled={isPending && pendingDelete?.id === r.id}
                      onClick={() => setPendingDelete(r)}
                    >
                      {t.common.delete}
                    </Button>
                  )}
                </div>
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>

      {viewing && (
        <PurchaseDetailModal purchaseId={viewing} onClose={() => setViewing(null)} />
      )}

      {editingId && (
        <EditPurchaseModal
          purchaseId={editingId}
          parts={parts}
          onClose={() => setEditingId(null)}
        />
      )}

      {pendingDelete && (
        <ConfirmDialog
          title={`Futa purchase ya ${pendingDelete.supplierName}?`}
          lines={[
            { label: t.adminCatalog.purchases.supplierName, value: pendingDelete.supplierName },
            { label: t.common.date, value: pendingDelete.createdAt.toLocaleDateString("sw-TZ") },
            {
              label: t.common.total,
              value: currency.format(pendingDelete.total),
              emphasis: true,
            },
          ]}
          warning="Hii itarudisha stock iliyoongezwa na deni la supplier kutoka kwenye purchase hii — hairudishiki. Haitafanya kazi kama purchase hii ina malipo yaliyorekodiwa dhidi yake."
          confirmLabel={t.common.delete}
          confirmVariant="danger"
          isSubmitting={isPending}
          onConfirm={confirmDelete}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </>
  );
}
