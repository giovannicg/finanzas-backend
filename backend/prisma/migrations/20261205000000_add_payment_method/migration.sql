-- AlterTable: cómo se pagó el gasto (tarjeta, efectivo, transferencia)
-- Las filas existentes vienen del SMS del banco, así que son todas con tarjeta.
ALTER TABLE "Transaction" ADD COLUMN "paymentMethod" TEXT NOT NULL DEFAULT 'CARD';

-- CreateIndex
CREATE INDEX "Transaction_userId_paymentMethod_idx" ON "Transaction"("userId", "paymentMethod");
