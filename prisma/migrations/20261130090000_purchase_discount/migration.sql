-- A discount the supplier gave on a credit purchase (e.g. bulk/loyalty discount). Purchase.total
-- already stores the net amount owed (what Supplier.balance is incremented by); this column is
-- only the breakdown, defaulting to 0 so existing rows read as "no discount".
ALTER TABLE "Purchase" ADD COLUMN "discount" DECIMAL(12,2) NOT NULL DEFAULT 0;
