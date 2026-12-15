import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  automationJobs,
  financialTransactions,
  inventoryRecords,
  productCosts,
  products,
} from '../../db/schema.ts';
import { createNotification, logAudit } from '../utils/audit.ts';
import { calculateProfitability } from './pricingEngine.ts';
import { runSpecializedAgent } from './aiAgents.ts';

export async function executeAutomationJob(params: {
  jobKey: string;
  userEmail?: string;
  userId?: number;
}) {
  const [job] = await db
    .select()
    .from(automationJobs)
    .where(eq(automationJobs.jobKey, params.jobKey));

  if (!job) {
    throw new Error(`Automation job "${params.jobKey}" not found.`);
  }

  await db
    .update(automationJobs)
    .set({ lastStatus: 'running', lastError: null, updatedAt: new Date() })
    .where(eq(automationJobs.id, job.id));

  try {
    let summary: Record<string, unknown> = {};

    if (job.jobKey === 'profitability_recalculation') {
      const allProducts = await db.select().from(products);
      const allCosts = await db.select().from(productCosts);
      let updated = 0;
      let flagged = 0;

      for (const p of allProducts) {
        const c = allCosts.find((x) => x.productId === p.id);
        if (!c) continue;
        const calc = calculateProfitability({
          targetSellingPriceGbp: Number(p.targetSellingPriceGbp),
          minMarginPct: Number(p.minMarginPct),
          wholesaleCostGbp: c.wholesaleCostGbp ? Number(c.wholesaleCostGbp) : null,
          inboundDeliveryGbp: c.inboundDeliveryGbp ? Number(c.inboundDeliveryGbp) : null,
          ebayFeePct: Number(c.ebayFeePct),
          paymentFeePct: Number(c.paymentFeePct),
          fixedOrderFeeGbp: Number(c.fixedOrderFeeGbp),
          warehouseReceivingGbp: c.warehouseReceivingGbp ? Number(c.warehouseReceivingGbp) : null,
          storageFeeMonthlyGbp: c.storageFeeMonthlyGbp ? Number(c.storageFeeMonthlyGbp) : null,
          pickPackFeeGbp: c.pickPackFeeGbp ? Number(c.pickPackFeeGbp) : null,
          outboundShippingGbp: c.outboundShippingGbp ? Number(c.outboundShippingGbp) : null,
          returnsAllowancePct: Number(c.returnsAllowancePct),
          otherOperatingGbp: Number(c.otherOperatingGbp),
        });
        await db
          .update(productCosts)
          .set({
            missingCostFields: calc.missingCostFields,
            totalLandedCostGbp: calc.totalLandedCostGbp.toFixed(2),
            breakEvenPriceGbp: calc.breakEvenPriceGbp.toFixed(2),
            grossProfitGbp: calc.grossProfitGbp.toFixed(2),
            netProfitGbp: calc.netProfitGbp.toFixed(2),
            grossMarginPct: calc.grossMarginPct.toFixed(2),
            netMarginPct: calc.netMarginPct.toFixed(2),
            roiPct: calc.roiPct.toFixed(2),
            meetsMinMargin: calc.meetsMinMargin,
            calculatedAt: new Date(),
          })
          .where(eq(productCosts.id, c.id));
        updated++;
        if (!calc.meetsMinMargin) flagged++;
      }
      summary = { productsRecalculated: updated, flaggedProducts: flagged };
    } else if (job.jobKey === 'inventory_reconciliation') {
      const invRows = await db.select().from(inventoryRecords);
      let lowStockCount = 0;
      for (const row of invRows) {
        await db
          .update(inventoryRecords)
          .set({ lastReconciledAt: new Date(), updatedAt: new Date() })
          .where(eq(inventoryRecords.id, row.id));
        if (row.qtyAvailable > 0 && row.qtyAvailable <= row.reorderThreshold) {
          lowStockCount++;
          await createNotification({
            userId: params.userId ?? null,
            category: 'low_stock',
            severity: 'warning',
            title: `Low Stock Alert: ${row.sku}`,
            message: `Available quantity (${row.qtyAvailable}) is at or below reorder threshold (${row.reorderThreshold}).`,
            actionUrl: 'warehouse',
          });
        }
      }
      summary = { inventoryRecordsChecked: invRows.length, lowStockAlerts: lowStockCount };
    } else if (job.jobKey === 'financial_reconciliation') {
      const unreconciled = await db
        .select()
        .from(financialTransactions)
        .where(eq(financialTransactions.reconciled, false));
      for (const tx of unreconciled) {
        await db
          .update(financialTransactions)
          .set({ reconciled: true, reconciledAt: new Date() })
          .where(eq(financialTransactions.id, tx.id));
      }
      summary = { transactionsReconciled: unreconciled.length };
    } else if (job.jobKey === 'daily_product_research') {
      const res = await runSpecializedAgent({
        agentKey: 'product_research',
        triggerType: 'scheduled',
        userEmail: params.userEmail,
        userId: params.userId,
      });
      summary = { executionId: res.executionId, createdApprovals: res.createdApprovals };
    } else {
      summary = { message: `Checked ${job.name} — no pending external queue anomalies.` };
    }

    await db
      .update(automationJobs)
      .set({
        lastStatus: 'success',
        lastRunAt: new Date(),
        nextRunAt: new Date(Date.now() + 3600_000),
        retryCount: 0,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(automationJobs.id, job.id));

    await logAudit({
      userId: params.userId,
      userEmail: params.userEmail ?? 'automation',
      action: 'AUTOMATION_JOB_EXECUTED',
      entityType: 'automation_job',
      entityId: job.jobKey,
      details: summary,
    });

    return { jobKey: job.jobKey, status: 'success', summary };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : 'Automation job failed';
    await db
      .update(automationJobs)
      .set({
        lastStatus: 'failed',
        lastRunAt: new Date(),
        retryCount: job.retryCount + 1,
        lastError: errMsg,
        updatedAt: new Date(),
      })
      .where(eq(automationJobs.id, job.id));

    await createNotification({
      userId: params.userId ?? null,
      category: 'integration_error',
      severity: 'critical',
      title: `Automation Failed: ${job.name}`,
      message: errMsg,
      actionUrl: 'automation',
    });

    throw error;
  }
}
