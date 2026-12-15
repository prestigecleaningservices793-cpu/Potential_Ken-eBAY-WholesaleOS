import express, { type Response } from 'express';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  aiAgents,
  aiExecutions,
  approvalRequests,
  auditLogs,
  automationJobs,
  customerOrders,
  ebayListings,
  financialTransactions,
  fulfilmentRequests,
  inventoryRecords,
  marketplaceAccounts,
  marketplaceSyncLogs,
  notifications,
  orderItems,
  orderStatusHistory,
  productCategories,
  productCosts,
  productResearchRecords,
  products,
  purchaseOrderItems,
  purchaseOrders,
  returnRequests,
  stockInspections,
  stockMovements,
  stockReceipts,
  supplierAgreements,
  supplierContacts,
  supplierProducts,
  supplierQuotations,
  suppliers,
  systemSettings,
  userProfiles,
  warehouseLocations,
  warehouseSyncLogs,
  warehouses,
} from '../../db/schema.ts';
import {
  type AuthRequest,
  checkApprovalLimit,
  requireAnyPermission,
  requireAuth,
  requirePermission,
} from '../../middleware/auth.ts';
import { createWarehouseAdapter } from '../adapters/warehouseAdapter.ts';
import {
  buildEbayAuthorizeUrl,
  createSignedEbayOAuthState,
  exchangeEbayAuthCode,
  fetchEbayOrders,
  getEbayDeveloperStatus,
  getEbayOAuthDiagnostics,
  getInventoryMappingPreviewTask,
  introspectEbayToken,
  publishListingToEbay,
  pushEbayTracking,
  revokeEbayAccountOAuth,
  startInventoryMappingPreviewTask,
  verifySignedEbayOAuthState,
} from '../adapters/ebayAdapter.ts';
import { runSpecializedAgent } from '../services/aiAgents.ts';
import { executeAutomationJob } from '../services/automationEngine.ts';
import { calculateProfitability } from '../services/pricingEngine.ts';
import { seedDevelopmentDemoData } from '../services/seedService.ts';
import { createNotification, logAudit } from '../utils/audit.ts';
import { encryptSecret, verifyHmacSignature } from '../utils/crypto.ts';
import {
  createEbayOAuthCallbackHandler,
  createEbayOAuthCompleteHandler,
} from './ebayOAuthCallback.ts';

export const apiRouter = express.Router();

function parsePositiveIntId(raw: string | string[] | undefined): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) {
    return null;
  }
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

// Public Health Check
apiRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'Meridian WholesaleOS API', timestamp: new Date().toISOString() });
});

// eBay OAuth Callback (must be accessible when eBay redirects browser popup/tab back)
apiRouter.get(
  ['/ebay/oauth/callback', '/ebay/oauth/callback/'],
  createEbayOAuthCallbackHandler({
    verifyState: verifySignedEbayOAuthState,
    exchangeCode: exchangeEbayAuthCode,
    recordAudit: logAudit,
  })
);

// Signature-verified external webhooks
apiRouter.post('/webhooks/warehouse', async (req, res) => {
  const secret = process.env.WAREHOUSE_WEBHOOK_SECRET;
  const sig = req.header('x-warehouse-signature');
  if (secret && !verifyHmacSignature(JSON.stringify(req.body), sig, secret)) {
    return res.status(401).json({ error: 'Invalid warehouse webhook signature' });
  }
  await logAudit({
    action: 'WAREHOUSE_WEBHOOK_RECEIVED',
    entityType: 'warehouse_webhook',
    entityId: String(req.body?.eventId || Date.now()),
    details: req.body ?? {},
  });
  return res.json({ received: true });
});

// All operational routes require verified Firebase JWT auth
apiRouter.use(requireAuth);

// Current User & Lazy Initial Seed
apiRouter.get('/me', async (req: AuthRequest, res: Response) => {
  try {
    await seedDevelopmentDemoData();
    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, req.dbUser!.id));
    const [rules] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.key, 'business_rules'));

    res.json({
      user: {
        id: req.dbUser!.id,
        uid: req.dbUser!.uid,
        email: req.dbUser!.email,
        displayName: req.dbUser!.displayName,
        roleName: req.dbUser!.roleName,
        permissions: req.dbUser!.permissions,
        approvalLimitGbp: req.dbUser!.approvalLimitGbp,
        isActive: req.dbUser!.isActive,
      },
      profile: profile ?? null,
      businessRules: rules?.value ?? {},
    });
  } catch (error) {
    console.error('Failed to load /api/me:', error);
    res.status(500).json({ error: 'Failed to load authenticated user profile' });
  }
});

apiRouter.put('/me/preferences', async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    notificationPreferences: z.record(z.string(), z.boolean()).optional(),
    companyName: z.string().min(2).max(160).optional(),
    jobTitle: z.string().min(2).max(120).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const [updated] = await db
      .insert(userProfiles)
      .values({
        userId: req.dbUser!.id,
        companyName: parsed.data.companyName ?? 'Meridian Wholesale UK Ltd',
        jobTitle: parsed.data.jobTitle ?? 'Operations Operator',
        ...(parsed.data.notificationPreferences
          ? { notificationPreferences: parsed.data.notificationPreferences }
          : {}),
      })
      .onConflictDoUpdate({
        target: userProfiles.userId,
        set: {
          ...(parsed.data.notificationPreferences
            ? { notificationPreferences: parsed.data.notificationPreferences }
            : {}),
          ...(parsed.data.companyName ? { companyName: parsed.data.companyName } : {}),
          ...(parsed.data.jobTitle ? { jobTitle: parsed.data.jobTitle } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();

    await logAudit({
      userId: req.dbUser!.id,
      userEmail: req.dbUser!.email,
      action: 'USER_PREFERENCES_UPDATED',
      entityType: 'user_profile',
      entityId: req.dbUser!.id,
    });

    res.json(updated);
  } catch (error) {
    console.error('Failed to update preferences:', error);
    res.status(500).json({ error: 'Failed to update user preferences' });
  }
});

// ============================================================================
// CENTRAL DASHBOARD OVERVIEW
// ============================================================================
apiRouter.get(
  '/dashboard/overview',
  requireAnyPermission(['dashboard:read', 'products:read', 'orders:read', 'financials:read']),
  async (req: AuthRequest, res: Response) => {
  try {
    const [
      allProducts,
      allCosts,
      allSuppliers,
      allPOs,
      allWarehouses,
      allInventory,
      allAccounts,
      allListings,
      allOrders,
      allReturns,
      allTx,
      allAgents,
      allApprovals,
      allNotifications,
    ] = await Promise.all([
      db.select().from(products),
      db.select().from(productCosts),
      db.select().from(suppliers),
      db.select().from(purchaseOrders),
      db.select().from(warehouses),
      db.select().from(inventoryRecords),
      db.select().from(marketplaceAccounts),
      db.select().from(ebayListings),
      db.select().from(customerOrders),
      db.select().from(returnRequests),
      db.select().from(financialTransactions),
      db.select().from(aiAgents),
      db.select().from(approvalRequests),
      db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.isRead, false),
            or(eq(notifications.userId, req.dbUser!.id), isNull(notifications.userId))
          )
        ),
    ]);

    const revenue = allTx
      .filter((t) => t.type === 'sale_revenue')
      .reduce((s, t) => s + Number(t.amountGbp), 0);
    const productCostsTotal = allOrders.reduce((s, o) => s + Number(o.orderTotalGbp) - Number(o.marketplaceFeeGbp) - Number(o.fulfilmentCostGbp) - Number(o.netOrderProfitGbp), 0);
    const totalOutflows = allTx
      .filter((t) => t.direction === 'outflow')
      .reduce((s, t) => s + Number(t.amountGbp), 0);
    const grossProfit = revenue - productCostsTotal;
    const netProfit = allOrders.reduce((s, o) => s + Number(o.netOrderProfitGbp), 0);
    const availableStockValue = allInventory.reduce(
      (s, i) => s + i.qtyAvailable * Number(i.unitValueGbp),
      0
    );

    res.json({
      kpis: {
        totalSalesCount: allOrders.length,
        totalOrdersCount: allOrders.length,
        totalRevenueGbp: Number(revenue.toFixed(2)),
        totalProductCostsGbp: Number(productCostsTotal.toFixed(2)),
        totalExpensesGbp: Number(totalOutflows.toFixed(2)),
        grossProfitGbp: Number(grossProfit.toFixed(2)),
        netProfitGbp: Number(netProfit.toFixed(2)),
        availableStockValueGbp: Number(availableStockValue.toFixed(2)),
        pendingPurchaseOrders: allPOs.filter((p) => ['pending_approval', 'approved', 'sent'].includes(p.status)).length,
        pendingWarehouseDeliveries: allPOs.filter((p) => ['sent', 'partially_received'].includes(p.status)).length,
        outstandingFulfilmentRequests: allOrders.filter((o) =>
          ['new', 'validated', 'reserved', 'sent_to_warehouse', 'picking', 'packing', 'stock_unavailable'].includes(
            o.fulfilmentStatus
          )
        ).length,
        pendingReturns: allReturns.filter((r) => !['refund_completed', 'inventory_updated', 'rejected'].includes(r.status)).length,
        pendingApprovals: allApprovals.filter((a) => a.status === 'pending').length,
        unreadNotifications: allNotifications.length,
      },
      productsSummary: {
        discovered: allProducts.filter((p) => p.status === 'discovered').length,
        researched: allProducts.filter((p) => p.status === 'researched').length,
        approved: allProducts.filter((p) => ['approved', 'active'].includes(p.status)).length,
        rejected: allProducts.filter((p) => p.status === 'rejected').length,
        activeListings: allListings.filter((l) => l.status === 'published').length,
        lowMarginCount: allCosts.filter((c) => !c.meetsMinMargin).length,
      },
      suppliersSummary: {
        activeSuppliers: allSuppliers.filter((s) => s.status === 'active').length,
        pendingPOs: allPOs.filter((p) => p.status === 'pending_approval').length,
        unpaidPOs: allPOs.filter((p) => p.paymentStatus !== 'paid').length,
      },
      warehouseSummary: {
        connectedWarehouses: allWarehouses.filter((w) => w.status === 'connected').length,
        totalAvailableUnits: allInventory.reduce((s, i) => s + i.qtyAvailable, 0),
        totalReservedUnits: allInventory.reduce((s, i) => s + i.qtyReserved, 0),
        damagedUnits: allInventory.reduce((s, i) => s + i.qtyDamaged, 0),
      },
      ebaySummary: {
        accounts: allAccounts.map((a) => ({
          id: a.id,
          environment: a.environment,
          connectionStatus: a.connectionStatus,
          accountName: a.accountName,
        })),
        activeListings: allListings.filter((l) => l.status === 'published').length,
        draftListings: allListings.filter((l) => ['draft', 'pending_approval'].includes(l.status)).length,
      },
      agentsSummary: {
        total: allAgents.length,
        running: allAgents.filter((a) => a.status === 'running').length,
        errored: allAgents.filter((a) => a.status === 'error').length,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Dashboard overview failed' });
  }
});

// ============================================================================
// PRODUCTS & PRICING ENGINE
// ============================================================================
apiRouter.get('/products', requirePermission('products:read'), async (_req: AuthRequest, res: Response) => {
  try {
    const [allProducts, allCosts, allCategories, allResearch, allInventory, allSupplierProds] =
      await Promise.all([
        db.select().from(products).orderBy(desc(products.id)),
        db.select().from(productCosts),
        db.select().from(productCategories),
        db.select().from(productResearchRecords).orderBy(desc(productResearchRecords.id)),
        db.select().from(inventoryRecords),
        db.select().from(supplierProducts),
      ]);

    const enriched = allProducts.map((p) => ({
      ...p,
      category: allCategories.find((c) => c.id === p.categoryId) ?? null,
      cost: allCosts.find((c) => c.productId === p.id) ?? null,
      research: allResearch.filter((r) => r.productId === p.id),
      inventory: allInventory.filter((i) => i.productId === p.id),
      supplierLinks: allSupplierProds.filter((sp) => sp.productId === p.id),
    }));

    res.json({ products: enriched, categories: allCategories });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to fetch products' });
  }
});

const productCreateSchema = z.object({
  sku: z.string().min(3),
  title: z.string().min(3),
  brand: z.string().min(1),
  categoryId: z.number().int().optional(),
  ean: z.string().optional(),
  description: z.string().optional(),
  targetSellingPriceGbp: z.number().nonnegative(),
  minMarginPct: z.number().min(0).max(95).default(18),
  wholesaleCostGbp: z.number().nonnegative().nullable().optional(),
  inboundDeliveryGbp: z.number().nonnegative().nullable().optional(),
  ebayFeePct: z.number().min(0).max(50).default(12.9),
  warehouseReceivingGbp: z.number().nonnegative().nullable().optional(),
  storageFeeMonthlyGbp: z.number().nonnegative().nullable().optional(),
  pickPackFeeGbp: z.number().nonnegative().nullable().optional(),
  outboundShippingGbp: z.number().nonnegative().nullable().optional(),
  returnsAllowancePct: z.number().min(0).max(50).default(3),
  otherOperatingGbp: z.number().nonnegative().default(0),
});

apiRouter.post('/products', requirePermission('products:write'), async (req: AuthRequest, res: Response) => {
  const parsed = productCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const d = parsed.data;
    const calc = calculateProfitability({
      targetSellingPriceGbp: d.targetSellingPriceGbp,
      minMarginPct: d.minMarginPct,
      wholesaleCostGbp: d.wholesaleCostGbp ?? null,
      inboundDeliveryGbp: d.inboundDeliveryGbp ?? null,
      ebayFeePct: d.ebayFeePct,
      warehouseReceivingGbp: d.warehouseReceivingGbp ?? null,
      storageFeeMonthlyGbp: d.storageFeeMonthlyGbp ?? null,
      pickPackFeeGbp: d.pickPackFeeGbp ?? null,
      outboundShippingGbp: d.outboundShippingGbp ?? null,
      returnsAllowancePct: d.returnsAllowancePct,
      otherOperatingGbp: d.otherOperatingGbp,
    });

    const [created] = await db
      .insert(products)
      .values({
        sku: d.sku.trim().toUpperCase(),
        title: d.title.trim(),
        brand: d.brand.trim(),
        categoryId: d.categoryId ?? null,
        ean: d.ean ?? null,
        description: d.description ?? '',
        status: 'discovered',
        targetSellingPriceGbp: d.targetSellingPriceGbp.toFixed(2),
        minMarginPct: d.minMarginPct.toFixed(2),
        createdBy: req.dbUser!.id,
      })
      .returning();

    const [costRow] = await db
      .insert(productCosts)
      .values({
        productId: created.id,
        wholesaleCostGbp: d.wholesaleCostGbp != null ? d.wholesaleCostGbp.toFixed(2) : null,
        inboundDeliveryGbp: d.inboundDeliveryGbp != null ? d.inboundDeliveryGbp.toFixed(2) : null,
        ebayFeePct: d.ebayFeePct.toFixed(2),
        warehouseReceivingGbp: d.warehouseReceivingGbp != null ? d.warehouseReceivingGbp.toFixed(2) : null,
        storageFeeMonthlyGbp: d.storageFeeMonthlyGbp != null ? d.storageFeeMonthlyGbp.toFixed(2) : null,
        pickPackFeeGbp: d.pickPackFeeGbp != null ? d.pickPackFeeGbp.toFixed(2) : null,
        outboundShippingGbp: d.outboundShippingGbp != null ? d.outboundShippingGbp.toFixed(2) : null,
        returnsAllowancePct: d.returnsAllowancePct.toFixed(2),
        otherOperatingGbp: d.otherOperatingGbp.toFixed(2),
        missingCostFields: calc.missingCostFields,
        totalLandedCostGbp: calc.totalLandedCostGbp.toFixed(2),
        breakEvenPriceGbp: calc.breakEvenPriceGbp.toFixed(2),
        grossProfitGbp: calc.grossProfitGbp.toFixed(2),
        netProfitGbp: calc.netProfitGbp.toFixed(2),
        grossMarginPct: calc.grossMarginPct.toFixed(2),
        netMarginPct: calc.netMarginPct.toFixed(2),
        roiPct: calc.roiPct.toFixed(2),
        meetsMinMargin: calc.meetsMinMargin,
      })
      .returning();

    await logAudit({
      userId: req.dbUser!.id,
      userEmail: req.dbUser!.email,
      action: 'PRODUCT_CREATED',
      entityType: 'product',
      entityId: created.id,
      details: { sku: created.sku, meetsMinMargin: calc.meetsMinMargin, missingCostFields: calc.missingCostFields },
    });

    res.status(201).json({ product: created, cost: costRow });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to create product' });
  }
});

apiRouter.put('/products/:id', requirePermission('products:write'), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid product ID' });
  const partialSchema = productCreateSchema.partial();
  const parsed = partialSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const [existing] = await db.select().from(products).where(eq(products.id, id));
    if (!existing) return res.status(404).json({ error: 'Product not found' });
    const [existingCost] = await db.select().from(productCosts).where(eq(productCosts.productId, id));

    const d = parsed.data;
    const targetPrice = d.targetSellingPriceGbp ?? Number(existing.targetSellingPriceGbp);
    const minMargin = d.minMarginPct ?? Number(existing.minMarginPct);

    const calc = calculateProfitability({
      targetSellingPriceGbp: targetPrice,
      minMarginPct: minMargin,
      wholesaleCostGbp:
        d.wholesaleCostGbp !== undefined
          ? d.wholesaleCostGbp
          : existingCost?.wholesaleCostGbp
            ? Number(existingCost.wholesaleCostGbp)
            : null,
      inboundDeliveryGbp:
        d.inboundDeliveryGbp !== undefined
          ? d.inboundDeliveryGbp
          : existingCost?.inboundDeliveryGbp
            ? Number(existingCost.inboundDeliveryGbp)
            : null,
      ebayFeePct: d.ebayFeePct ?? (existingCost ? Number(existingCost.ebayFeePct) : 12.9),
      warehouseReceivingGbp:
        d.warehouseReceivingGbp !== undefined
          ? d.warehouseReceivingGbp
          : existingCost?.warehouseReceivingGbp
            ? Number(existingCost.warehouseReceivingGbp)
            : null,
      storageFeeMonthlyGbp:
        d.storageFeeMonthlyGbp !== undefined
          ? d.storageFeeMonthlyGbp
          : existingCost?.storageFeeMonthlyGbp
            ? Number(existingCost.storageFeeMonthlyGbp)
            : null,
      pickPackFeeGbp:
        d.pickPackFeeGbp !== undefined
          ? d.pickPackFeeGbp
          : existingCost?.pickPackFeeGbp
            ? Number(existingCost.pickPackFeeGbp)
            : null,
      outboundShippingGbp:
        d.outboundShippingGbp !== undefined
          ? d.outboundShippingGbp
          : existingCost?.outboundShippingGbp
            ? Number(existingCost.outboundShippingGbp)
            : null,
      returnsAllowancePct: d.returnsAllowancePct ?? (existingCost ? Number(existingCost.returnsAllowancePct) : 3),
      otherOperatingGbp: d.otherOperatingGbp ?? (existingCost ? Number(existingCost.otherOperatingGbp) : 0),
    });

    const [updatedProd] = await db
      .update(products)
      .set({
        ...(d.title ? { title: d.title } : {}),
        ...(d.brand ? { brand: d.brand } : {}),
        ...(d.description !== undefined ? { description: d.description } : {}),
        targetSellingPriceGbp: targetPrice.toFixed(2),
        minMarginPct: minMargin.toFixed(2),
        updatedAt: new Date(),
      })
      .where(eq(products.id, id))
      .returning();

    if (existingCost) {
      await db
        .update(productCosts)
        .set({
          ...(d.wholesaleCostGbp !== undefined
            ? { wholesaleCostGbp: d.wholesaleCostGbp != null ? d.wholesaleCostGbp.toFixed(2) : null }
            : {}),
          ...(d.inboundDeliveryGbp !== undefined
            ? { inboundDeliveryGbp: d.inboundDeliveryGbp != null ? d.inboundDeliveryGbp.toFixed(2) : null }
            : {}),
          ...(d.warehouseReceivingGbp !== undefined
            ? { warehouseReceivingGbp: d.warehouseReceivingGbp != null ? d.warehouseReceivingGbp.toFixed(2) : null }
            : {}),
          ...(d.storageFeeMonthlyGbp !== undefined
            ? { storageFeeMonthlyGbp: d.storageFeeMonthlyGbp != null ? d.storageFeeMonthlyGbp.toFixed(2) : null }
            : {}),
          ...(d.pickPackFeeGbp !== undefined
            ? { pickPackFeeGbp: d.pickPackFeeGbp != null ? d.pickPackFeeGbp.toFixed(2) : null }
            : {}),
          ...(d.outboundShippingGbp !== undefined
            ? { outboundShippingGbp: d.outboundShippingGbp != null ? d.outboundShippingGbp.toFixed(2) : null }
            : {}),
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
        .where(eq(productCosts.id, existingCost.id));
    }

    await logAudit({
      userId: req.dbUser!.id,
      userEmail: req.dbUser!.email,
      action: 'PRODUCT_UPDATED',
      entityType: 'product',
      entityId: id,
    });

    res.json({ product: updatedProd, profitability: calc });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to update product' });
  }
});

apiRouter.post('/products/:id/status', requirePermission('products:write'), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid product ID' });
  const schema = z.object({
    status: z.enum(['discovered', 'researched', 'approved', 'rejected', 'active', 'archived']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const [updated] = await db
    .update(products)
    .set({
      status: parsed.data.status,
      ...(parsed.data.status === 'approved'
        ? { approvedBy: req.dbUser!.id, approvedAt: new Date() }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(products.id, id))
    .returning();

  if (!updated) return res.status(404).json({ error: 'Product not found' });

  await logAudit({
    userId: req.dbUser!.id,
    userEmail: req.dbUser!.email,
    action: `PRODUCT_STATUS_${parsed.data.status.toUpperCase()}`,
    entityType: 'product',
    entityId: id,
  });

  res.json(updated);
});

// ============================================================================
// SUPPLIERS & QUOTATIONS
// ============================================================================
apiRouter.get('/suppliers', requirePermission('suppliers:read'), async (_req: AuthRequest, res: Response) => {
  try {
    const [allSuppliers, allContacts, allAgreements, allQuots, allSupProds, allProducts] =
      await Promise.all([
        db.select().from(suppliers).orderBy(desc(suppliers.id)),
        db.select().from(supplierContacts),
        db.select().from(supplierAgreements),
        db.select().from(supplierQuotations).orderBy(desc(supplierQuotations.id)),
        db.select().from(supplierProducts),
        db.select().from(products),
      ]);

    const enriched = allSuppliers.map((s) => ({
      ...s,
      contacts: allContacts.filter((c) => c.supplierId === s.id),
      agreements: allAgreements.filter((a) => a.supplierId === s.id),
      quotations: allQuots
        .filter((q) => q.supplierId === s.id)
        .map((q) => ({ ...q, productTitle: allProducts.find((p) => p.id === q.productId)?.title })),
      catalogueCount: allSupProds.filter((sp) => sp.supplierId === s.id).length,
    }));

    res.json({ suppliers: enriched });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load suppliers' });
  }
});

apiRouter.post('/suppliers', requirePermission('suppliers:write'), async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    name: z.string().min(2),
    code: z.string().min(2),
    country: z.string().default('United Kingdom'),
    paymentTerms: z.string().default('Net 30'),
    leadTimeDays: z.number().int().min(1).default(5),
    minOrderValueGbp: z.number().nonnegative().default(250),
    website: z.string().optional(),
    contactName: z.string().optional(),
    contactEmail: z.string().email().optional(),
    notes: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const d = parsed.data;
  const [created] = await db
    .insert(suppliers)
    .values({
      name: d.name,
      code: d.code.toUpperCase(),
      country: d.country,
      paymentTerms: d.paymentTerms,
      leadTimeDays: d.leadTimeDays,
      minOrderValueGbp: d.minOrderValueGbp.toFixed(2),
      website: d.website ?? null,
      notes: d.notes ?? null,
    })
    .returning();

  if (d.contactName && d.contactEmail) {
    await db.insert(supplierContacts).values({
      supplierId: created.id,
      name: d.contactName,
      email: d.contactEmail,
      isPrimary: true,
    });
  }

  await logAudit({
    userId: req.dbUser!.id,
    userEmail: req.dbUser!.email,
    action: 'SUPPLIER_CREATED',
    entityType: 'supplier',
    entityId: created.id,
    details: { name: created.name, code: created.code },
  });

  res.status(201).json(created);
});

apiRouter.post('/suppliers/:id/quotations', requirePermission('suppliers:write'), async (req: AuthRequest, res: Response) => {
  const supplierId = parsePositiveIntId(req.params.id);
  if (!supplierId) return res.status(400).json({ error: 'Invalid supplier ID' });
  const schema = z.object({
    productId: z.number().int(),
    unitPriceGbp: z.number().positive(),
    moq: z.number().int().positive().default(10),
    shippingCostGbp: z.number().nonnegative().default(0),
    notes: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const d = parsed.data;
  const quoteRef = `QT-${Date.now().toString().slice(-6)}`;
  const [quote] = await db
    .insert(supplierQuotations)
    .values({
      supplierId,
      productId: d.productId,
      quoteRef,
      unitPriceGbp: d.unitPriceGbp.toFixed(2),
      moq: d.moq,
      shippingCostGbp: d.shippingCostGbp.toFixed(2),
      notes: d.notes ?? null,
    })
    .returning();

  await db
    .insert(supplierProducts)
    .values({
      supplierId,
      productId: d.productId,
      supplierSku: `SUP-${d.productId}`,
      unitCostGbp: d.unitPriceGbp.toFixed(2),
      moq: d.moq,
      lastQuotedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [supplierProducts.supplierId, supplierProducts.productId],
      set: { unitCostGbp: d.unitPriceGbp.toFixed(2), moq: d.moq, lastQuotedAt: new Date() },
    });

  res.status(201).json(quote);
});

// ============================================================================
// PURCHASING & DIRECT SUPPLIER-TO-WAREHOUSE DELIVERIES
// ============================================================================
apiRouter.get('/purchase-orders', requirePermission('suppliers:read'), async (_req: AuthRequest, res: Response) => {
  try {
    const [allPOs, allItems, allSuppliers, allWarehouses, allProducts, allReceipts, allInspections] =
      await Promise.all([
        db.select().from(purchaseOrders).orderBy(desc(purchaseOrders.id)),
        db.select().from(purchaseOrderItems),
        db.select().from(suppliers),
        db.select().from(warehouses),
        db.select().from(products),
        db.select().from(stockReceipts),
        db.select().from(stockInspections),
      ]);

    const enriched = allPOs.map((po) => {
      const receipts = allReceipts
        .filter((r) => r.purchaseOrderId === po.id)
        .map((r) => ({
          ...r,
          inspections: allInspections.filter((i) => i.stockReceiptId === r.id),
        }));
      return {
        ...po,
        supplierName: allSuppliers.find((s) => s.id === po.supplierId)?.name ?? 'Unknown',
        warehouseName: allWarehouses.find((w) => w.id === po.warehouseId)?.name ?? 'Unknown',
        items: allItems
          .filter((i) => i.purchaseOrderId === po.id)
          .map((i) => ({ ...i, productTitle: allProducts.find((p) => p.id === i.productId)?.title })),
        receipts,
      };
    });

    res.json({ purchaseOrders: enriched });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load POs' });
  }
});

apiRouter.post('/purchase-orders', requireAnyPermission(['purchasing:write', 'suppliers:write']), async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    supplierId: z.number().int(),
    warehouseId: z.number().int(),
    shippingCostGbp: z.number().nonnegative().default(0),
    notes: z.string().optional(),
    items: z
      .array(
        z.object({
          productId: z.number().int(),
          quantityOrdered: z.number().int().positive(),
          unitCostGbp: z.number().positive(),
          supplierSku: z.string().optional(),
        })
      )
      .min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const d = parsed.data;
  const subtotal = d.items.reduce((s, i) => s + i.quantityOrdered * i.unitCostGbp, 0);
  const total = subtotal + d.shippingCostGbp;
  const poNumber = `PO-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}`;

  const [po] = await db
    .insert(purchaseOrders)
    .values({
      poNumber,
      supplierId: d.supplierId,
      warehouseId: d.warehouseId,
      status: 'pending_approval',
      subtotalGbp: subtotal.toFixed(2),
      shippingCostGbp: d.shippingCostGbp.toFixed(2),
      totalGbp: total.toFixed(2),
      paymentStatus: 'unpaid',
      notes: d.notes ?? 'Direct supplier delivery to fulfilment warehouse.',
    })
    .returning();

  for (const item of d.items) {
    await db.insert(purchaseOrderItems).values({
      purchaseOrderId: po.id,
      productId: item.productId,
      supplierSku: item.supplierSku || `SUP-${item.productId}`,
      quantityOrdered: item.quantityOrdered,
      unitCostGbp: item.unitCostGbp.toFixed(2),
      lineTotalGbp: (item.quantityOrdered * item.unitCostGbp).toFixed(2),
    });
  }

  // Always require human approval before sending PO or committing financial spend
  await db.insert(approvalRequests).values({
    actionType: 'purchase_order',
    entityType: 'purchase_order',
    entityId: String(po.id),
    title: `Approve Purchase Order ${poNumber} (£${total.toFixed(2)})`,
    requestedByAgent: 'Purchasing Agent',
    aiRecommendation: `Purchase order ${poNumber} created for ${d.items.length} line item(s) totalling £${total.toFixed(2)} delivered directly to warehouse. Requires operator approval before issuing to supplier.`,
    financialImpactGbp: total.toFixed(2),
    supportingEvidence: { poNumber, supplierId: d.supplierId, warehouseId: d.warehouseId, items: d.items },
    status: 'pending',
  });

  await createNotification({
    userId: req.dbUser!.id,
    category: 'approval',
    severity: 'warning',
    title: `PO Approval Required: ${poNumber}`,
    message: `Total £${total.toFixed(2)} awaiting your decision before sending to supplier.`,
    actionUrl: 'approvals',
  });

  await logAudit({
    userId: req.dbUser!.id,
    userEmail: req.dbUser!.email,
    action: 'PURCHASE_ORDER_CREATED_PENDING_APPROVAL',
    entityType: 'purchase_order',
    entityId: po.id,
    details: { poNumber, totalGbp: total.toFixed(2) },
  });

  res.status(201).json(po);
});

// Warehouse Inbound Receipt & Inspection Reconciliation (supports partial, damaged, missing, rejected)
apiRouter.post('/purchase-orders/:id/receive', requireAnyPermission(['inventory:write', 'warehouses:write']), async (req: AuthRequest, res: Response) => {
  const poId = parsePositiveIntId(req.params.id);
  if (!poId) return res.status(400).json({ error: 'Invalid purchase order ID' });
  const schema = z.object({
    notes: z.string().optional(),
    inspections: z
      .array(
        z.object({
          productId: z.number().int(),
          receivedQty: z.number().int().nonnegative(),
          acceptedQty: z.number().int().nonnegative(),
          damagedQty: z.number().int().nonnegative().default(0),
          rejectedQty: z.number().int().nonnegative().default(0),
          notes: z.string().optional(),
        })
      )
      .min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const result = await db.transaction(async (tx) => {
      const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId));
      if (!po) throw new Error('Purchase order not found.');
      if (!['approved', 'sent', 'partially_received'].includes(po.status)) {
        throw new Error(`Cannot receive stock for PO in status "${po.status}". Approve PO first.`);
      }

      const poItems = await tx
        .select()
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.purchaseOrderId, poId));

      let anyDiscrepancy = false;
      let allFullyReceived = true;

      const receiptRef = `REC-${po.poNumber}-${Date.now().toString().slice(-4)}`;
      const [receipt] = await tx
        .insert(stockReceipts)
        .values({
          purchaseOrderId: po.id,
          warehouseId: po.warehouseId,
          receiptRef,
          status: 'received',
          receivedBy: 'Warehouse Intake & QA',
          notes: parsed.data.notes ?? 'Direct supplier delivery inspected at warehouse.',
        })
        .returning();

      for (const insp of parsed.data.inspections) {
        const poItem = poItems.find((x) => x.productId === insp.productId);
        if (!poItem) continue;

        const remainingExpected = Math.max(0, poItem.quantityOrdered - poItem.quantityReceived);
        const missingQty = Math.max(0, remainingExpected - insp.receivedQty);
        const hasIssue = missingQty > 0 || insp.damagedQty > 0 || insp.rejectedQty > 0;
        if (hasIssue) anyDiscrepancy = true;

        const newQtyReceived = poItem.quantityReceived + insp.receivedQty;
        if (newQtyReceived < poItem.quantityOrdered) allFullyReceived = false;

        await tx
          .update(purchaseOrderItems)
          .set({ quantityReceived: newQtyReceived })
          .where(eq(purchaseOrderItems.id, poItem.id));

        await tx.insert(stockInspections).values({
          stockReceiptId: receipt.id,
          productId: insp.productId,
          expectedQty: remainingExpected,
          receivedQty: insp.receivedQty,
          acceptedQty: insp.acceptedQty,
          damagedQty: insp.damagedQty,
          missingQty,
          rejectedQty: insp.rejectedQty,
          inspectionStatus: hasIssue ? 'discrepancy' : 'passed',
          disputeStatus: hasIssue ? 'raised' : 'none',
          notes: insp.notes ?? null,
        });

        const [prod] = await tx.select().from(products).where(eq(products.id, insp.productId));
        if (!prod) continue;

        const [existingInv] = await tx
          .select()
          .from(inventoryRecords)
          .where(
            sql`${inventoryRecords.productId} = ${insp.productId} AND ${inventoryRecords.warehouseId} = ${po.warehouseId}`
          );

        if (existingInv) {
          const prevAvail = existingInv.qtyAvailable;
          const nextAvail = prevAvail + insp.acceptedQty;
          await tx
            .update(inventoryRecords)
            .set({
              qtyReceived: existingInv.qtyReceived + insp.receivedQty,
              qtyInspected: existingInv.qtyInspected + insp.receivedQty,
              qtyAccepted: existingInv.qtyAccepted + insp.acceptedQty,
              qtyAvailable: nextAvail,
              qtyDamaged: existingInv.qtyDamaged + insp.damagedQty,
              lastReconciledAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(inventoryRecords.id, existingInv.id));

          await tx.insert(stockMovements).values({
            inventoryId: existingInv.id,
            productId: insp.productId,
            warehouseId: po.warehouseId,
            movementType: 'receipt',
            quantityDelta: insp.acceptedQty,
            previousAvailable: prevAvail,
            newAvailable: nextAvail,
            referenceType: 'stock_receipt',
            referenceId: receiptRef,
            reason: `Warehouse receipt ${receiptRef} (${insp.acceptedQty} accepted, ${insp.damagedQty} damaged, ${missingQty} missing)`,
            performedBy: req.dbUser!.email,
          });
        } else {
          const [newInv] = await tx
            .insert(inventoryRecords)
            .values({
              productId: insp.productId,
              warehouseId: po.warehouseId,
              supplierId: po.supplierId,
              sku: prod.sku,
              qtyOrdered: poItem.quantityOrdered,
              qtyReceived: insp.receivedQty,
              qtyInspected: insp.receivedQty,
              qtyAccepted: insp.acceptedQty,
              qtyAvailable: insp.acceptedQty,
              qtyDamaged: insp.damagedQty,
              unitValueGbp: poItem.unitCostGbp,
            })
            .returning();

          await tx.insert(stockMovements).values({
            inventoryId: newInv.id,
            productId: insp.productId,
            warehouseId: po.warehouseId,
            movementType: 'receipt',
            quantityDelta: insp.acceptedQty,
            previousAvailable: 0,
            newAvailable: insp.acceptedQty,
            referenceType: 'stock_receipt',
            referenceId: receiptRef,
            reason: `Initial warehouse receipt ${receiptRef}`,
            performedBy: req.dbUser!.email,
          });
        }

        // Eligible for eBay once accepted stock enters warehouse
        if (insp.acceptedQty > 0 && prod.status === 'researched') {
          await tx
            .update(products)
            .set({ status: 'approved', approvedBy: req.dbUser!.id, approvedAt: new Date() })
            .where(eq(products.id, prod.id));
        }
      }

      const newPoStatus = anyDiscrepancy
        ? 'discrepancy'
        : allFullyReceived
          ? 'received'
          : 'partially_received';

      await tx
        .update(purchaseOrders)
        .set({ status: newPoStatus, updatedAt: new Date() })
        .where(eq(purchaseOrders.id, po.id));

      await tx
        .update(stockReceipts)
        .set({ status: anyDiscrepancy ? 'discrepancy' : allFullyReceived ? 'received' : 'partial' })
        .where(eq(stockReceipts.id, receipt.id));

      return { receiptRef, newPoStatus, anyDiscrepancy };
    });

    if (result.anyDiscrepancy) {
      await createNotification({
        userId: req.dbUser!.id,
        category: 'discrepancy',
        severity: 'critical',
        title: `Warehouse Delivery Discrepancy (${result.receiptRef})`,
        message: 'Received quantities or condition did not match ordered PO quantities. Supplier dispute raised.',
        actionUrl: 'purchasing',
      });
    } else {
      await createNotification({
        userId: req.dbUser!.id,
        category: 'delivery',
        severity: 'success',
        title: `Stock Received & Reconciled (${result.receiptRef})`,
        message: 'Accepted stock has entered warehouse inventory and is eligible for eBay listing.',
        actionUrl: 'warehouse',
      });
    }

    await logAudit({
      userId: req.dbUser!.id,
      userEmail: req.dbUser!.email,
      action: 'STOCK_RECEIPT_RECONCILED',
      entityType: 'purchase_order',
      entityId: poId,
      details: result,
    });

    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to receive delivery' });
  }
});

// ============================================================================
// WAREHOUSE & INVENTORY MANAGEMENT
// ============================================================================
apiRouter.get('/warehouses', requireAnyPermission(['warehouses:read', 'inventory:read']), async (_req: AuthRequest, res: Response) => {
  try {
    const [allWarehouses, allLocations, allLogs, allInv, allMovements, allProducts, allSuppliers] =
      await Promise.all([
        db.select().from(warehouses),
        db.select().from(warehouseLocations),
        db.select().from(warehouseSyncLogs).orderBy(desc(warehouseSyncLogs.id)).limit(40),
        db.select().from(inventoryRecords).orderBy(desc(inventoryRecords.id)),
        db.select().from(stockMovements).orderBy(desc(stockMovements.id)).limit(50),
        db.select().from(products),
        db.select().from(suppliers),
      ]);

    const inventoryEnriched = allInv.map((inv) => {
      const prod = allProducts.find((p) => p.id === inv.productId);
      const sup = allSuppliers.find((s) => s.id === inv.supplierId);
      const wh = allWarehouses.find((w) => w.id === inv.warehouseId);
      return {
        ...inv,
        productTitle: prod?.title ?? inv.sku,
        supplierName: sup?.name ?? 'Unassigned',
        warehouseName: wh?.name ?? 'Warehouse',
        stockValueGbp: (inv.qtyAvailable * Number(inv.unitValueGbp)).toFixed(2),
      };
    });

    res.json({
      warehouses: allWarehouses.map((w) => ({
        ...w,
        encryptedCredentials: w.encryptedCredentials ? '••••••••' : null,
        locations: allLocations.filter((l) => l.warehouseId === w.id),
      })),
      syncLogs: allLogs,
      inventory: inventoryEnriched,
      movements: allMovements,
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load warehouse data' });
  }
});

apiRouter.put('/warehouses/:id', requirePermission('warehouses:write'), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid warehouse ID' });
  const schema = z.object({
    name: z.string().min(2).optional(),
    providerType: z.enum(['mock_3pl', 'custom_api']).optional(),
    apiBaseUrl: z.string().nullable().optional(),
    apiKey: z.string().optional(),
    authType: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const d = parsed.data;
  const [updated] = await db
    .update(warehouses)
    .set({
      ...(d.name ? { name: d.name } : {}),
      ...(d.providerType ? { providerType: d.providerType } : {}),
      ...(d.apiBaseUrl !== undefined ? { apiBaseUrl: d.apiBaseUrl } : {}),
      ...(d.authType ? { authType: d.authType } : {}),
      ...(d.apiKey ? { encryptedCredentials: encryptSecret(d.apiKey) } : {}),
      updatedAt: new Date(),
    })
    .where(eq(warehouses.id, id))
    .returning();

  if (!updated) return res.status(404).json({ error: 'Warehouse not found' });

  await logAudit({
    userId: req.dbUser!.id,
    userEmail: req.dbUser!.email,
    action: 'WAREHOUSE_CONFIG_UPDATED',
    entityType: 'warehouse',
    entityId: id,
    details: { providerType: updated.providerType, apiBaseUrl: updated.apiBaseUrl },
  });

  res.json({ ...updated, encryptedCredentials: updated.encryptedCredentials ? '••••••••' : null });
});

apiRouter.post('/warehouses/:id/test-connection', requireAnyPermission(['warehouses:write', 'inventory:write']), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid warehouse ID' });
  const [wh] = await db.select().from(warehouses).where(eq(warehouses.id, id));
  if (!wh) return res.status(404).json({ error: 'Warehouse not found' });

  const adapter = createWarehouseAdapter(wh);
  try {
    const result = await adapter.testConnection();
    await db
      .update(warehouses)
      .set({ status: 'connected', lastSyncAt: new Date(), lastError: null })
      .where(eq(warehouses.id, id));
    await db.insert(warehouseSyncLogs).values({
      warehouseId: id,
      operation: 'test_connection',
      direction: 'outbound',
      status: 'success',
      responsePayload: result as unknown as Record<string, unknown>,
    });
    res.json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Connection failed';
    await db
      .update(warehouses)
      .set({ status: 'error', lastError: msg })
      .where(eq(warehouses.id, id));
    await db.insert(warehouseSyncLogs).values({
      warehouseId: id,
      operation: 'test_connection',
      direction: 'outbound',
      status: 'failed',
      errorMessage: msg,
    });
    res.status(502).json({ error: msg });
  }
});

apiRouter.post('/inventory/:id/adjust', requirePermission('inventory:write'), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid inventory ID' });
  const schema = z.object({
    delta: z.number().int().refine((n) => n !== 0, 'Delta cannot be 0'),
    reason: z.string().min(4),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const updated = await db.transaction(async (tx) => {
      const [inv] = await tx.select().from(inventoryRecords).where(eq(inventoryRecords.id, id));
      if (!inv) throw new Error('Inventory record not found.');
      const nextAvail = inv.qtyAvailable + parsed.data.delta;
      if (nextAvail < 0) throw new Error('Adjustment would result in negative available stock.');

      const [saved] = await tx
        .update(inventoryRecords)
        .set({ qtyAvailable: nextAvail, lastReconciledAt: new Date(), updatedAt: new Date() })
        .where(eq(inventoryRecords.id, id))
        .returning();

      await tx.insert(stockMovements).values({
        inventoryId: inv.id,
        productId: inv.productId,
        warehouseId: inv.warehouseId,
        movementType: 'adjustment',
        quantityDelta: parsed.data.delta,
        previousAvailable: inv.qtyAvailable,
        newAvailable: nextAvail,
        referenceType: 'manual_adjustment',
        referenceId: String(inv.id),
        reason: parsed.data.reason,
        performedBy: req.dbUser!.email,
      });

      return saved;
    });

    await logAudit({
      userId: req.dbUser!.id,
      userEmail: req.dbUser!.email,
      action: 'INVENTORY_ADJUSTED',
      entityType: 'inventory',
      entityId: id,
      details: parsed.data,
    });

    res.json(updated);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Adjustment failed' });
  }
});

// ============================================================================
// EBAY UK SANDBOX & PRODUCTION INTEGRATION
// ============================================================================
apiRouter.get('/ebay/status', requireAnyPermission(['ebay:read', 'orders:read']), async (_req: AuthRequest, res: Response) => {
  try {
    const [accounts, listings, syncLogs, allProducts] = await Promise.all([
      db.select().from(marketplaceAccounts),
      db.select().from(ebayListings).orderBy(desc(ebayListings.id)),
      db.select().from(marketplaceSyncLogs).orderBy(desc(marketplaceSyncLogs.id)).limit(30),
      db.select().from(products),
    ]);

    const activeEnv = accounts[0]?.environment === 'production' ? 'production' : 'sandbox';

    res.json({
      developerConfig: getEbayDeveloperStatus(activeEnv),
      accounts: accounts.map((a) => ({
        ...a,
        encryptedAccessToken: undefined,
        encryptedRefreshToken: undefined,
      })),
      listings: listings.map((l) => ({
        ...l,
        productTitle: allProducts.find((p) => p.id === l.productId)?.title ?? l.sku,
      })),
      syncLogs,
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load eBay status' });
  }
});

apiRouter.get('/ebay/oauth/url', requirePermission('ebay:write'), async (req: AuthRequest, res: Response) => {
  const accountId = Number(req.query.accountId || 1);
  if (!Number.isSafeInteger(accountId) || accountId <= 0) {
    return res.status(400).json({ error: 'Invalid marketplace account ID' });
  }
  const [account] = await db
    .select()
    .from(marketplaceAccounts)
    .where(eq(marketplaceAccounts.id, accountId));
  if (!account) return res.status(404).json({ error: 'Marketplace account not found' });

  const env = account.environment === 'production' ? 'production' : 'sandbox';
  const state = createSignedEbayOAuthState(account.id, env);
  const diagnostics = getEbayOAuthDiagnostics({
    environment: env,
    state,
  });
  console.info('[eBay OAuth Diagnostics]', diagnostics);

  try {
    const prompt = req.query.prompt === 'login' ? 'login' : undefined;
    const locale = typeof req.query.locale === 'string' && req.query.locale.trim() ? req.query.locale.trim() : undefined;
    const url = buildEbayAuthorizeUrl({
      environment: env,
      state,
      locale,
      prompt,
    });
    res.json({ url, diagnostics });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : 'Unable to construct eBay OAuth URL',
      diagnostics,
    });
  }
});

apiRouter.post(
  '/ebay/oauth/complete',
  requirePermission('ebay:write'),
  createEbayOAuthCompleteHandler({
    verifyState: verifySignedEbayOAuthState,
    getAccountEnvironment: async (accountId) => {
      const [account] = await db
        .select({ environment: marketplaceAccounts.environment })
        .from(marketplaceAccounts)
        .where(eq(marketplaceAccounts.id, accountId));
      if (!account) return null;
      return account.environment === 'production' ? 'production' : 'sandbox';
    },
    exchangeCode: exchangeEbayAuthCode,
    recordAudit: logAudit,
  })
);

apiRouter.post('/ebay/accounts/:id/introspect', requireAnyPermission(['ebay:read', 'ebay:write']), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid marketplace account ID' });
  try {
    const result = await introspectEbayToken({ accountId: id });
    await logAudit({
      userId: req.dbUser!.id,
      userEmail: req.dbUser!.email,
      action: 'EBAY_TOKEN_INTROSPECTED',
      entityType: 'marketplace_account',
      entityId: id,
      details: {
        environment: result.environment,
        active: result.introspection.active,
        tokenType: result.introspection.token_type ?? null,
      },
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to introspect eBay OAuth token' });
  }
});

apiRouter.post('/ebay/accounts/:id/revoke', requirePermission('ebay:write'), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid marketplace account ID' });
  try {
    const result = await revokeEbayAccountOAuth(id);
    await logAudit({
      userId: req.dbUser!.id,
      userEmail: req.dbUser!.email,
      action: 'EBAY_OAUTH_REVOKED',
      entityType: 'marketplace_account',
      entityId: id,
      details: result,
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to revoke eBay OAuth token' });
  }
});

apiRouter.post('/ebay/accounts/:id/environment', requirePermission('ebay:write'), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid marketplace account ID' });
  const schema = z.object({ environment: z.enum(['sandbox', 'production']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const [updated] = await db
    .update(marketplaceAccounts)
    .set({
      environment: parsed.data.environment,
      clientId: null,
      connectionStatus: 'disconnected',
      encryptedAccessToken: null,
      encryptedRefreshToken: null,
      tokenExpiresAt: null,
      lastError: `Switched to ${parsed.data.environment}. Re-authorise via OAuth.`,
      updatedAt: new Date(),
    })
    .where(eq(marketplaceAccounts.id, id))
    .returning();

  await logAudit({
    userId: req.dbUser!.id,
    userEmail: req.dbUser!.email,
    action: 'EBAY_ENVIRONMENT_SWITCHED',
    entityType: 'marketplace_account',
    entityId: id,
    details: { environment: parsed.data.environment },
  });

  res.json(updated);
});

apiRouter.post('/ebay/listings', requirePermission('ebay:write'), async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    productId: z.number().int().positive(),
    marketplaceAccountId: z.number().int().positive(),
    listingTitle: z.string().min(5).max(80),
    listingDescription: z.string().min(10),
    categoryId: z.string().default('20625'),
    listingPriceGbp: z.number().positive(),
    quantityListed: z.number().int().nonnegative(),
    itemSpecifics: z.record(z.string(), z.string()).optional(),
    mappingReferenceId: z.string().trim().min(1).max(25).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const d = parsed.data;
  const [prod] = await db.select().from(products).where(eq(products.id, d.productId));
  if (!prod) return res.status(404).json({ error: 'Product not found' });

  const mergedSpecifics: Record<string, string> = {
    ...(prod.itemSpecifics ?? {}),
    ...(d.itemSpecifics ?? {}),
    ...(d.mappingReferenceId ? { mappingReferenceID: d.mappingReferenceId } : {}),
  };

  const [listing] = await db
    .insert(ebayListings)
    .values({
      productId: prod.id,
      marketplaceAccountId: d.marketplaceAccountId,
      sku: prod.sku,
      listingTitle: d.listingTitle,
      listingDescription: d.listingDescription,
      categoryId: d.categoryId,
      itemSpecifics: mergedSpecifics,
      listingPriceGbp: d.listingPriceGbp.toFixed(2),
      quantityListed: d.quantityListed,
      status: 'pending_approval',
    })
    .returning();

  await db.insert(approvalRequests).values({
    actionType: 'ebay_listing_publish',
    entityType: 'ebay_listing',
    entityId: String(listing.id),
    title: `Publish eBay UK Listing: ${d.listingTitle} (£${d.listingPriceGbp.toFixed(2)})`,
    requestedByAgent: 'eBay Listing Agent',
    aiRecommendation: `New eBay UK listing prepared for SKU ${prod.sku} at £${d.listingPriceGbp.toFixed(2)}. Operator approval required before publishing.`,
    financialImpactGbp: d.listingPriceGbp.toFixed(2),
    supportingEvidence: {
      sku: prod.sku,
      listingId: listing.id,
      categoryId: d.categoryId,
      ...(d.mappingReferenceId ? { mappingReferenceId: d.mappingReferenceId } : {}),
    },
    status: 'pending',
  });

  if (d.mappingReferenceId) {
    await logAudit({
      userId: req.dbUser!.id,
      userEmail: req.dbUser!.email,
      action: 'EBAY_LISTING_CREATED_FROM_MAPPING',
      entityType: 'ebay_listing',
      entityId: listing.id,
      details: { sku: prod.sku, mappingReferenceId: d.mappingReferenceId, categoryId: d.categoryId },
    });
  }

  res.status(201).json(listing);
});

apiRouter.post('/ebay/accounts/:id/sync-orders', requireAnyPermission(['ebay:write', 'orders:write']), async (req: AuthRequest, res: Response) => {
  const accountId = parsePositiveIntId(req.params.id);
  if (!accountId) return res.status(400).json({ error: 'Invalid marketplace account ID' });
  try {
    const orders = await fetchEbayOrders(accountId);
    res.json({ importedCount: orders.length, orders });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'eBay order sync failed' });
  }
});

apiRouter.post('/ebay/inventory-mapping/preview', requirePermission('ebay:write'), async (req: AuthRequest, res: Response) => {
  const schema = z
    .object({
      accountId: z.number().int().positive(),
      productId: z.number().int().positive().optional(),
      productIds: z.array(z.number().int().positive()).min(1).max(10).optional(),
      marketplaceId: z.literal('EBAY_US').default('EBAY_US'),
      mode: z.enum(['details', 'gtin']).default('details'),
      gtinType: z.enum(['EAN', 'UPC', 'ISBN']).optional(),
      categoryName: z.string().trim().max(250).optional(),
    })
    .refine((val) => Boolean(val.productId || (val.productIds && val.productIds.length > 0)), {
      message: 'Provide productId or productIds (up to 10 products).',
    });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { accountId, productId, productIds, marketplaceId, mode, gtinType, categoryName } = parsed.data;
  const targetIds = Array.from(new Set(productIds ?? (productId ? [productId] : [])));

  const matchedProducts = await db.select().from(products).where(inArray(products.id, targetIds));
  if (matchedProducts.length === 0) return res.status(404).json({ error: 'Product not found' });

  const categoriesList = await db.select().from(productCategories);
  const categoryNameById = new Map(categoriesList.map((c) => [c.id, c.name]));

  try {
    const result = await startInventoryMappingPreviewTask({
      accountId,
      marketplaceId,
      products: matchedProducts.map((prod) => ({
        sku: prod.sku,
        title: prod.title,
        categoryName: categoryName || (prod.categoryId ? categoryNameById.get(prod.categoryId) ?? null : null),
        brand: prod.brand,
        ean: prod.ean,
        upc: prod.upc,
        imageUrls: prod.imageUrls ?? [],
        itemSpecifics: prod.itemSpecifics ?? {},
        mode,
        gtinType,
      })),
    });

    const mutationOut = result.data.startListingPreviewsCreation;
    const task = mutationOut?.listingPreviewsCreationTask ?? null;
    const graphqlErrors = mutationOut?.errors ?? null;

    await logAudit({
      userId: req.dbUser!.id,
      userEmail: req.dbUser!.email,
      action: 'EBAY_INVENTORY_MAPPING_STARTED',
      entityType: 'product',
      entityId: matchedProducts[0].id,
      details: {
        skus: matchedProducts.map((p) => p.sku),
        accountId,
        marketplaceId,
        mode,
        endpoint: result.endpoint,
        taskId: task?.id ?? null,
        completionStatus: task?.result?.completionStatus ?? null,
      },
    });

    res.json({
      endpoint: result.endpoint,
      environment: result.environment,
      marketplaceId,
      errors: graphqlErrors,
      task,
    });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : 'Inventory mapping GraphQL request failed',
    });
  }
});

apiRouter.get('/ebay/inventory-mapping/tasks/:taskId', requireAnyPermission(['ebay:read', 'ebay:write']), async (req: AuthRequest, res: Response) => {
  const taskId = typeof req.params.taskId === 'string' ? req.params.taskId.trim() : '';
  if (!taskId || taskId.length > 25) {
    return res.status(400).json({ error: 'Inventory Mapping taskId must be 1 to 25 characters' });
  }

  const accountId = Number(req.query.accountId || 1);
  if (!Number.isSafeInteger(accountId) || accountId <= 0) {
    return res.status(400).json({ error: 'Invalid marketplace account ID' });
  }
  const marketplaceId = 'EBAY_US';

  try {
    const result = await getInventoryMappingPreviewTask({
      accountId,
      taskId,
      marketplaceId,
    });
    const out = result.data.listingPreviewsCreationTaskById;
    res.json({
      endpoint: result.endpoint,
      environment: result.environment,
      marketplaceId,
      requestedId: out?.requestedId ?? taskId,
      task: out?.listingPreviewsCreationTask ?? null,
    });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : 'Failed to fetch Inventory Mapping task status',
    });
  }
});

// ============================================================================
// ORDERS & WAREHOUSE FULFILMENT AUTOMATION (WITH OVERSALE & DUPLICATE LOCK)
// ============================================================================
apiRouter.get('/orders', requirePermission('orders:read'), async (_req: AuthRequest, res: Response) => {
  try {
    const [allOrders, allItems, allHistory, allFulfilment] = await Promise.all([
      db.select().from(customerOrders).orderBy(desc(customerOrders.id)),
      db.select().from(orderItems),
      db.select().from(orderStatusHistory).orderBy(desc(orderStatusHistory.id)),
      db.select().from(fulfilmentRequests),
    ]);

    const enriched = allOrders.map((o) => ({
      ...o,
      items: allItems.filter((i) => i.orderId === o.id),
      history: allHistory.filter((h) => h.orderId === o.id),
      fulfilmentRequest: allFulfilment.find((f) => f.orderId === o.id) ?? null,
    }));

    res.json({ orders: enriched });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load orders' });
  }
});

// Idempotent Sandbox / Webhook Order Ingestion with atomic inventory reservation
apiRouter.post('/orders/ingest', requirePermission('orders:write'), async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    externalOrderId: z.string().min(4),
    buyerUsername: z.string().min(2),
    buyerCity: z.string().min(2).default('London'),
    buyerPostcode: z.string().min(3).default('SW1A 1AA'),
    items: z
      .array(
        z.object({
          sku: z.string(),
          quantity: z.number().int().positive(),
          unitPriceGbp: z.number().positive(),
        })
      )
      .min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const d = parsed.data;
  try {
    const outcome = await db.transaction(async (tx) => {
      // Idempotency: prevent duplicate orders
      const [existing] = await tx
        .select()
        .from(customerOrders)
        .where(eq(customerOrders.externalOrderId, d.externalOrderId));
      if (existing) {
        return { duplicate: true, order: existing };
      }

      const [account] = await tx.select().from(marketplaceAccounts).limit(1);
      let orderTotal = 0;
      let totalUnitCost = 0;
      let stockUnavailable = false;
      const resolvedItems: Array<{
        productId: number;
        sku: string;
        title: string;
        quantity: number;
        unitPriceGbp: number;
        unitCostGbp: number;
        invId: number | null;
      }> = [];

      for (const item of d.items) {
        const [prod] = await tx.select().from(products).where(eq(products.sku, item.sku));
        if (!prod) throw new Error(`Unknown product SKU: ${item.sku}`);
        const [cost] = await tx.select().from(productCosts).where(eq(productCosts.productId, prod.id));
        const [inv] = await tx
          .select()
          .from(inventoryRecords)
          .where(eq(inventoryRecords.productId, prod.id))
          .limit(1);

        if (!inv || inv.qtyAvailable < item.quantity) {
          stockUnavailable = true;
        }

        const unitCost = Number(cost?.wholesaleCostGbp ?? 0);
        orderTotal += item.quantity * item.unitPriceGbp;
        totalUnitCost += item.quantity * unitCost;
        resolvedItems.push({
          productId: prod.id,
          sku: prod.sku,
          title: prod.title,
          quantity: item.quantity,
          unitPriceGbp: item.unitPriceGbp,
          unitCostGbp: unitCost,
          invId: inv?.id ?? null,
        });
      }

      const ebayFee = Number((orderTotal * 0.129 + 0.3).toFixed(2));
      const fulfilmentEst = 5.1;
      const netProfit = Number((orderTotal - totalUnitCost - ebayFee - fulfilmentEst).toFixed(2));

      const [createdOrder] = await tx
        .insert(customerOrders)
        .values({
          externalOrderId: d.externalOrderId,
          marketplaceAccountId: account?.id ?? null,
          marketplace: 'ebay_uk',
          buyerUsername: d.buyerUsername,
          buyerPostcode: d.buyerPostcode,
          shippingAddressMasked: {
            city: d.buyerCity,
            postcodePrefix: d.buyerPostcode.split(' ')[0] || 'UK',
            country: 'GB',
          },
          orderTotalGbp: orderTotal.toFixed(2),
          marketplaceFeeGbp: ebayFee.toFixed(2),
          fulfilmentCostGbp: fulfilmentEst.toFixed(2),
          netOrderProfitGbp: netProfit.toFixed(2),
          paymentStatus: 'paid',
          fulfilmentStatus: stockUnavailable ? 'stock_unavailable' : 'reserved',
        })
        .returning();

      for (const ri of resolvedItems) {
        await tx.insert(orderItems).values({
          orderId: createdOrder.id,
          productId: ri.productId,
          sku: ri.sku,
          title: ri.title,
          quantity: ri.quantity,
          unitPriceGbp: ri.unitPriceGbp.toFixed(2),
          lineTotalGbp: (ri.quantity * ri.unitPriceGbp).toFixed(2),
          unitCostGbp: ri.unitCostGbp.toFixed(2),
        });

        if (!stockUnavailable && ri.invId) {
          const [inv] = await tx
            .select()
            .from(inventoryRecords)
            .where(eq(inventoryRecords.id, ri.invId));
          if (inv) {
            const prevAvail = inv.qtyAvailable;
            const nextAvail = prevAvail - ri.quantity;
            await tx
              .update(inventoryRecords)
              .set({
                qtyAvailable: nextAvail,
                qtyReserved: inv.qtyReserved + ri.quantity,
                updatedAt: new Date(),
              })
              .where(eq(inventoryRecords.id, inv.id));

            await tx.insert(stockMovements).values({
              inventoryId: inv.id,
              productId: ri.productId,
              warehouseId: inv.warehouseId,
              movementType: 'reservation',
              quantityDelta: -ri.quantity,
              previousAvailable: prevAvail,
              newAvailable: nextAvail,
              referenceType: 'customer_order',
              referenceId: d.externalOrderId,
              reason: `Stock reserved for order ${d.externalOrderId}`,
              performedBy: 'Order Management Agent',
            });
          }
        }
      }

      await tx.insert(orderStatusHistory).values({
        orderId: createdOrder.id,
        fromStatus: null,
        toStatus: createdOrder.fulfilmentStatus,
        note: stockUnavailable
          ? 'Stock unavailable — flagged immediately. Auto-purchasing blocked pending operator approval.'
          : 'Order validated and inventory reserved.',
        actor: 'Order Management Agent',
      });

      await tx.insert(financialTransactions).values([
        {
          transactionRef: `TX-ORD-${createdOrder.id}-REV`,
          type: 'sale_revenue',
          direction: 'inflow',
          amountGbp: orderTotal.toFixed(2),
          referenceType: 'order',
          referenceId: d.externalOrderId,
          description: `eBay UK order ${d.externalOrderId} revenue`,
        },
        {
          transactionRef: `TX-ORD-${createdOrder.id}-FEE`,
          type: 'marketplace_fee',
          direction: 'outflow',
          amountGbp: ebayFee.toFixed(2),
          referenceType: 'order',
          referenceId: d.externalOrderId,
          description: `eBay UK selling fee for ${d.externalOrderId}`,
        },
      ]);

      return { duplicate: false, stockUnavailable, order: createdOrder };
    });

    if (outcome.duplicate) {
      return res.status(200).json({ message: 'Duplicate order ignored (idempotent).', order: outcome.order });
    }

    if (outcome.stockUnavailable) {
      await createNotification({
        userId: req.dbUser!.id,
        category: 'low_stock',
        severity: 'critical',
        title: `Stock Unavailable for Order ${d.externalOrderId}`,
        message: 'Order flagged immediately. Replacement stock will NOT be purchased without your approval.',
        actionUrl: 'orders',
      });
    }

    res.status(201).json(outcome.order);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Order ingestion failed' });
  }
});

apiRouter.post('/orders/:id/send-to-warehouse', requirePermission('orders:write'), async (req: AuthRequest, res: Response) => {
  const orderId = parsePositiveIntId(req.params.id);
  if (!orderId) return res.status(400).json({ error: 'Invalid order ID' });
  try {
    const [order] = await db.select().from(customerOrders).where(eq(customerOrders.id, orderId));
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.fulfilmentStatus === 'stock_unavailable') {
      return res.status(400).json({ error: 'Cannot fulfil order while stock is unavailable.' });
    }

    const [existingReq] = await db
      .select()
      .from(fulfilmentRequests)
      .where(eq(fulfilmentRequests.orderId, orderId));
    if (existingReq) {
      return res.json({ message: 'Fulfilment request already submitted (idempotent).', fulfilmentRequest: existingReq });
    }

    const [wh] = await db.select().from(warehouses).limit(1);
    if (!wh) return res.status(400).json({ error: 'No warehouse configured.' });

    const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
    const adapter = createWarehouseAdapter(wh);
    const submission = await adapter.submitFulfilmentOrder({
      externalOrderId: order.externalOrderId,
      buyerPostcode: order.buyerPostcode,
      shippingCity: order.shippingAddressMasked.city,
      items: items.map((i) => ({ sku: i.sku, title: i.title, quantity: i.quantity })),
    });

    const [createdReq] = await db
      .insert(fulfilmentRequests)
      .values({
        orderId,
        warehouseId: wh.id,
        warehouseRequestId: submission.warehouseRequestId,
        status: 'acknowledged',
      })
      .returning();

    await db
      .update(customerOrders)
      .set({
        fulfilmentStatus: 'sent_to_warehouse',
        warehouseDispatchRef: submission.warehouseRequestId,
        updatedAt: new Date(),
      })
      .where(eq(customerOrders.id, orderId));

    await db.insert(orderStatusHistory).values({
      orderId,
      fromStatus: order.fulfilmentStatus,
      toStatus: 'sent_to_warehouse',
      note: `Sent to ${wh.name} (${submission.warehouseRequestId})`,
      actor: req.dbUser!.email,
    });

    await db.insert(warehouseSyncLogs).values({
      warehouseId: wh.id,
      operation: 'submit_fulfilment_order',
      direction: 'outbound',
      status: 'success',
      requestPayload: { externalOrderId: order.externalOrderId },
      responsePayload: submission.rawResponse,
    });

    res.json(createdReq);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Warehouse submission failed' });
  }
});

apiRouter.post('/orders/:id/sync-dispatch', requirePermission('orders:write'), async (req: AuthRequest, res: Response) => {
  const orderId = parsePositiveIntId(req.params.id);
  if (!orderId) return res.status(400).json({ error: 'Invalid order ID' });
  try {
    const [order] = await db.select().from(customerOrders).where(eq(customerOrders.id, orderId));
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const [fulfilReq] = await db
      .select()
      .from(fulfilmentRequests)
      .where(eq(fulfilmentRequests.orderId, orderId));
    if (!fulfilReq) {
      return res.status(400).json({ error: 'Send order to warehouse before syncing dispatch.' });
    }

    const [wh] = await db.select().from(warehouses).where(eq(warehouses.id, fulfilReq.warehouseId));
    if (!wh) return res.status(404).json({ error: 'Warehouse not found' });

    const adapter = createWarehouseAdapter(wh);
    const dispatch = await adapter.getFulfilmentStatus(fulfilReq.warehouseRequestId);

    if (dispatch.status === 'dispatched' && order.fulfilmentStatus !== 'dispatched') {
      await db.transaction(async (tx) => {
        const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId));
        for (const item of items) {
          const [inv] = await tx
            .select()
            .from(inventoryRecords)
            .where(
              sql`${inventoryRecords.productId} = ${item.productId} AND ${inventoryRecords.warehouseId} = ${wh.id}`
            );
          if (inv) {
            await tx
              .update(inventoryRecords)
              .set({
                qtyReserved: Math.max(0, inv.qtyReserved - item.quantity),
                qtyDispatched: inv.qtyDispatched + item.quantity,
                updatedAt: new Date(),
              })
              .where(eq(inventoryRecords.id, inv.id));
          }
        }

        await tx
          .update(fulfilmentRequests)
          .set({
            status: 'dispatched',
            dispatchedAt: new Date(),
            shippingCostGbp: (dispatch.shippingCostGbp ?? 3.45).toFixed(2),
            updatedAt: new Date(),
          })
          .where(eq(fulfilmentRequests.id, fulfilReq.id));

        await tx
          .update(customerOrders)
          .set({
            fulfilmentStatus: 'dispatched',
            trackingNumber: dispatch.trackingNumber ?? null,
            carrier: dispatch.carrier ?? null,
            dispatchedAt: new Date(),
            trackingSyncedToEbayAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(customerOrders.id, orderId));

        await tx.insert(orderStatusHistory).values({
          orderId,
          fromStatus: order.fulfilmentStatus,
          toStatus: 'dispatched',
          note: `Dispatched via ${dispatch.carrier} (${dispatch.trackingNumber})`,
          actor: 'Warehouse Management Agent',
        });

        await tx.insert(financialTransactions).values({
          transactionRef: `TX-SHIP-${orderId}`,
          type: 'shipping_expense',
          direction: 'outflow',
          amountGbp: (dispatch.shippingCostGbp ?? 3.45).toFixed(2),
          referenceType: 'order',
          referenceId: order.externalOrderId,
          description: `Outbound shipping (${dispatch.carrier}) for ${order.externalOrderId}`,
        });
      });

      // Attempt live eBay tracking sync if account is connected via OAuth
      if (order.marketplaceAccountId && dispatch.trackingNumber && dispatch.carrier) {
        const [acc] = await db
          .select()
          .from(marketplaceAccounts)
          .where(eq(marketplaceAccounts.id, order.marketplaceAccountId));
        if (acc?.connectionStatus === 'connected') {
          await pushEbayTracking({
            accountId: acc.id,
            externalOrderId: order.externalOrderId,
            trackingNumber: dispatch.trackingNumber,
            carrier: dispatch.carrier,
            lineItems: [{ lineItemId: '1', quantity: 1 }],
          }).catch((e) => console.error('Live eBay tracking push note:', e));
        }
      }
    }

    res.json(dispatch);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Dispatch sync failed' });
  }
});

// ============================================================================
// RETURNS & WAREHOUSE INSPECTIONS
// ============================================================================
apiRouter.get('/returns', requireAnyPermission(['returns:read', 'orders:read']), async (_req: AuthRequest, res: Response) => {
  try {
    const [allReturns, allOrders] = await Promise.all([
      db.select().from(returnRequests).orderBy(desc(returnRequests.id)),
      db.select().from(customerOrders),
    ]);
    res.json({
      returns: allReturns.map((r) => ({
        ...r,
        externalOrderId: allOrders.find((o) => o.id === r.orderId)?.externalOrderId ?? '',
      })),
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load returns' });
  }
});

apiRouter.post('/returns', requireAnyPermission(['returns:write', 'orders:write']), async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    orderId: z.number().int(),
    reason: z.string().min(3),
    customerComment: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const [order] = await db
    .select()
    .from(customerOrders)
    .where(eq(customerOrders.id, parsed.data.orderId));
  if (!order) return res.status(404).json({ error: 'Order not found' });

  const returnRef = `RET-${Date.now().toString().slice(-6)}`;
  const [created] = await db
    .insert(returnRequests)
    .values({
      returnRef,
      orderId: order.id,
      reason: parsed.data.reason,
      customerComment: parsed.data.customerComment ?? '',
      status: 'requested',
      recommendedRefundGbp: order.orderTotalGbp,
      requiresApproval: true,
    })
    .returning();

  await createNotification({
    userId: req.dbUser!.id,
    category: 'return',
    severity: 'warning',
    title: `New Return Request ${returnRef}`,
    message: `Order ${order.externalOrderId}: ${parsed.data.reason}. Awaiting warehouse receipt & inspection.`,
    actionUrl: 'returns',
  });

  res.status(201).json(created);
});

apiRouter.post('/returns/:id/inspect', requireAnyPermission(['returns:write', 'orders:write']), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid return request ID' });
  const schema = z.object({
    conditionGrade: z.enum(['resalable', 'damaged_minor', 'damaged_unsellable', 'incomplete']),
    inspectionNotes: z.string().min(4),
    photoUrls: z.array(z.string()).default([]),
    recommendedRefundGbp: z.number().nonnegative(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const d = parsed.data;
  const aiRec =
    d.conditionGrade === 'resalable'
      ? `Item verified resalable. Recommend full refund (£${d.recommendedRefundGbp.toFixed(2)}) and restocking to available inventory.`
      : `Item graded "${d.conditionGrade}". Recommend partial/reviewed refund (£${d.recommendedRefundGbp.toFixed(2)}) and supplier/damaged stock review.`;

  const [updated] = await db
    .update(returnRequests)
    .set({
      conditionGrade: d.conditionGrade,
      inspectionNotes: d.inspectionNotes,
      photoUrls: d.photoUrls,
      recommendedRefundGbp: d.recommendedRefundGbp.toFixed(2),
      aiRecommendation: aiRec,
      status: 'refund_recommended',
      requiresApproval: true,
      updatedAt: new Date(),
    })
    .where(eq(returnRequests.id, id))
    .returning();

  if (!updated) return res.status(404).json({ error: 'Return request not found' });

  // Always queue refund approval if > £25 or non-resalable
  await db.insert(approvalRequests).values({
    actionType: 'exceptional_refund',
    entityType: 'return_request',
    entityId: String(updated.id),
    title: `Approve Refund for ${updated.returnRef} (£${d.recommendedRefundGbp.toFixed(2)})`,
    requestedByAgent: 'Returns Management Agent',
    aiRecommendation: aiRec,
    financialImpactGbp: d.recommendedRefundGbp.toFixed(2),
    supportingEvidence: {
      returnRef: updated.returnRef,
      conditionGrade: d.conditionGrade,
      inspectionNotes: d.inspectionNotes,
      photoCount: d.photoUrls.length,
    },
    status: 'pending',
  });

  await logAudit({
    userId: req.dbUser!.id,
    userEmail: req.dbUser!.email,
    action: 'RETURN_INSPECTION_RECORDED',
    entityType: 'return_request',
    entityId: id,
    details: { conditionGrade: d.conditionGrade, recommendedRefundGbp: d.recommendedRefundGbp },
  });

  res.json(updated);
});

// ============================================================================
// FINANCIALS & DOWNLOADABLE REPORTS (CSV / EXCEL XML / JSON)
// ============================================================================
apiRouter.get('/financials', requirePermission('financials:read'), async (_req: AuthRequest, res: Response) => {
  try {
    const txs = await db
      .select()
      .from(financialTransactions)
      .orderBy(desc(financialTransactions.transactionDate));

    const sumByType = (type: string) =>
      txs.filter((t) => t.type === type).reduce((s, t) => s + Number(t.amountGbp), 0);

    const revenue = sumByType('sale_revenue');
    const supplierPayments = sumByType('supplier_payment');
    const marketplaceFees = sumByType('marketplace_fee');
    const warehouseFees = sumByType('warehouse_fee');
    const shippingExpenses = sumByType('shipping_expense');
    const refunds = sumByType('refund');
    const operatingExpenses = sumByType('operating_expense');
    const totalOutflows =
      supplierPayments + marketplaceFees + warehouseFees + shippingExpenses + refunds + operatingExpenses;

    res.json({
      summary: {
        revenueGbp: Number(revenue.toFixed(2)),
        supplierPaymentsGbp: Number(supplierPayments.toFixed(2)),
        marketplaceFeesGbp: Number(marketplaceFees.toFixed(2)),
        warehouseFeesGbp: Number(warehouseFees.toFixed(2)),
        shippingExpensesGbp: Number(shippingExpenses.toFixed(2)),
        refundsGbp: Number(refunds.toFixed(2)),
        operatingExpensesGbp: Number(operatingExpenses.toFixed(2)),
        netCashFlowGbp: Number((revenue - totalOutflows).toFixed(2)),
        unreconciledCount: txs.filter((t) => !t.reconciled).length,
      },
      transactions: txs,
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load financials' });
  }
});

apiRouter.post('/financials/reconcile', requirePermission('financials:write'), async (req: AuthRequest, res: Response) => {
  const result = await executeAutomationJob({
    jobKey: 'financial_reconciliation',
    userEmail: req.dbUser!.email,
    userId: req.dbUser!.id,
  });
  res.json(result);
});

apiRouter.get('/reports/export', requirePermission('reports:export'), async (req: AuthRequest, res: Response) => {
  const format = String(req.query.format || 'csv');
  const reportType = String(req.query.type || 'pnl');

  let headers: string[] = [];
  let rows: Array<Array<string | number>> = [];

  if (reportType === 'inventory') {
    const inv = await db.select().from(inventoryRecords);
    headers = ['SKU', 'Ordered', 'Received', 'Accepted', 'Available', 'Reserved', 'Dispatched', 'Damaged', 'Unit Value GBP'];
    rows = inv.map((i) => [
      i.sku,
      i.qtyOrdered,
      i.qtyReceived,
      i.qtyAccepted,
      i.qtyAvailable,
      i.qtyReserved,
      i.qtyDispatched,
      i.qtyDamaged,
      i.unitValueGbp,
    ]);
  } else if (reportType === 'orders') {
    const orders = await db.select().from(customerOrders);
    headers = ['Order ID', 'Status', 'Total GBP', 'eBay Fee GBP', 'Fulfilment GBP', 'Net Profit GBP', 'Tracking'];
    rows = orders.map((o) => [
      o.externalOrderId,
      o.fulfilmentStatus,
      o.orderTotalGbp,
      o.marketplaceFeeGbp,
      o.fulfilmentCostGbp,
      o.netOrderProfitGbp,
      o.trackingNumber || '',
    ]);
  } else {
    const txs = await db.select().from(financialTransactions);
    headers = ['Ref', 'Type', 'Direction', 'Amount GBP', 'Reconciled', 'Description', 'Date'];
    rows = txs.map((t) => [
      t.transactionRef,
      t.type,
      t.direction,
      t.amountGbp,
      t.reconciled ? 'Yes' : 'No',
      t.description,
      t.transactionDate.toISOString().split('T')[0],
    ]);
  }

  await logAudit({
    userId: req.dbUser!.id,
    userEmail: req.dbUser!.email,
    action: 'REPORT_EXPORTED',
    entityType: 'report',
    entityId: `${reportType}.${format}`,
  });

  if (format === 'excel') {
    const xmlRows = [headers, ...rows]
      .map(
        (r) =>
          `<Row>${r
            .map(
              (cell) =>
                `<Cell><Data ss:Type="${typeof cell === 'number' ? 'Number' : 'String'}">${String(cell)
                  .replace(/&/g, '&amp;')
                  .replace(/</g, '&lt;')}</Data></Cell>`
            )
            .join('')}</Row>`
      )
      .join('');
    const xml = `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="MeridianReport"><Table>${xmlRows}</Table></Worksheet></Workbook>`;
    res.setHeader('Content-Type', 'application/vnd.ms-excel');
    res.setHeader('Content-Disposition', `attachment; filename="meridian-${reportType}.xls"`);
    return res.send(xml);
  }

  const csvLines = [headers, ...rows]
    .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="meridian-${reportType}.csv"`);
  return res.send(csvLines);
});

// ============================================================================
// AI AGENTS, APPROVAL QUEUE, AUTOMATION, NOTIFICATIONS & AUDIT LOGS
// ============================================================================
apiRouter.get('/agents', requireAnyPermission(['agents:read', 'products:read']), async (_req: AuthRequest, res: Response) => {
  try {
    const [agents, executions] = await Promise.all([
      db.select().from(aiAgents).orderBy(aiAgents.id),
      db.select().from(aiExecutions).orderBy(desc(aiExecutions.id)).limit(40),
    ]);
    res.json({ agents, executions });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load AI agents' });
  }
});

apiRouter.post('/agents/:agentKey/run', requirePermission('agents:manage'), async (req: AuthRequest, res: Response) => {
  try {
    const result = await runSpecializedAgent({
      agentKey: req.params.agentKey,
      triggerType: 'manual',
      contextInput: req.body ?? {},
      userEmail: req.dbUser!.email,
      userId: req.dbUser!.id,
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Agent execution failed' });
  }
});

apiRouter.post('/agents/:agentKey/toggle', requirePermission('agents:manage'), async (req: AuthRequest, res: Response) => {
  const [agent] = await db
    .select()
    .from(aiAgents)
    .where(eq(aiAgents.agentKey, req.params.agentKey));
  if (!agent) return res.status(404).json({ error: 'Agent not found' });

  const nextStatus = agent.status === 'disabled' ? 'idle' : 'disabled';
  const [updated] = await db
    .update(aiAgents)
    .set({ status: nextStatus })
    .where(eq(aiAgents.id, agent.id))
    .returning();
  res.json(updated);
});

apiRouter.get('/approvals', requireAnyPermission(['approvals:read', 'approvals:decide', 'products:read']), async (_req: AuthRequest, res: Response) => {
  const rows = await db.select().from(approvalRequests).orderBy(desc(approvalRequests.id));
  res.json({ approvals: rows });
});

apiRouter.post('/approvals/:id/decide', requirePermission('approvals:decide'), async (req: AuthRequest, res: Response) => {
  const id = parsePositiveIntId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid approval ID' });

  const schema = z.object({
    decision: z.enum(['approved', 'rejected']),
    notes: z.string().max(1000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const [approval] = await db
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, id));
  if (!approval) return res.status(404).json({ error: 'Approval request not found' });
  if (approval.status !== 'pending') {
    return res.status(400).json({ error: `Approval already decided (${approval.status}).` });
  }

  // Server-side financial approval limit enforcement
  if (parsed.data.decision === 'approved') {
    const limitCheck = checkApprovalLimit(req.dbUser!, Number(approval.financialImpactGbp ?? 0));
    if (!limitCheck.allowed) {
      await logAudit({
        userId: req.dbUser!.id,
        userEmail: req.dbUser!.email,
        action: 'APPROVAL_LIMIT_EXCEEDED',
        entityType: 'approval_request',
        entityId: id,
        details: {
          title: approval.title,
          impactGbp: limitCheck.impactGbp,
          approvalLimitGbp: limitCheck.limitGbp,
        },
      });
      return res.status(403).json({
        error: `Forbidden: Financial impact (£${limitCheck.impactGbp.toFixed(2)}) exceeds your approval limit (£${limitCheck.limitGbp.toFixed(2)}).`,
        code: 'APPROVAL_LIMIT_EXCEEDED',
      });
    }
  }

  let executionResult: Record<string, unknown> = { decision: parsed.data.decision };

  if (parsed.data.decision === 'approved') {
    // Execute the approved business commitment safely
    if (approval.actionType === 'purchase_order' && approval.entityType === 'purchase_order') {
      const poId = Number(approval.entityId);
      const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId));
      if (po) {
        await db
          .update(purchaseOrders)
          .set({
            status: 'sent',
            approvedBy: req.dbUser!.id,
            approvedAt: new Date(),
            sentAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(purchaseOrders.id, po.id));

        const [wh] = await db.select().from(warehouses).where(eq(warehouses.id, po.warehouseId));
        if (wh) {
          const adapter = createWarehouseAdapter(wh);
          const asn = await adapter.notifyInboundDelivery({
            poNumber: po.poNumber,
            supplierName: 'Approved Supplier',
            expectedDate: null,
            items: [],
          });
          executionResult = { poNumber: po.poNumber, status: 'sent', warehouseAsn: asn };
        }
      }
    } else if (
      approval.actionType === 'ebay_listing_publish' &&
      approval.entityType === 'ebay_listing'
    ) {
      const listingId = Number(approval.entityId);
      const [listing] = await db.select().from(ebayListings).where(eq(ebayListings.id, listingId));
      if (listing) {
        const [acc] = await db
          .select()
          .from(marketplaceAccounts)
          .where(eq(marketplaceAccounts.id, listing.marketplaceAccountId));
        const [prod] = await db.select().from(products).where(eq(products.id, listing.productId));

        if (acc?.connectionStatus === 'connected') {
          const pub = await publishListingToEbay({
            accountId: acc.id,
            sku: listing.sku,
            title: listing.listingTitle,
            description: listing.listingDescription,
            priceGbp: listing.listingPriceGbp,
            quantity: Math.max(1, listing.quantityListed),
            categoryId: listing.categoryId || '20625',
            imageUrls: prod?.imageUrls ?? [],
            itemSpecifics: listing.itemSpecifics,
          });
          await db
            .update(ebayListings)
            .set({
              status: 'published',
              offerId: pub.offerId,
              ebayItemId: pub.ebayItemId,
              lastSyncedAt: new Date(),
            })
            .where(eq(ebayListings.id, listing.id));
          executionResult = { listingId: listing.id, publishedToEbay: true, ...pub };
        } else {
          // Mark approved locally, awaiting live eBay Sandbox OAuth connection
          await db
            .update(ebayListings)
            .set({
              status: 'approved',
              syncError: 'Approved by operator. Connect eBay UK Sandbox OAuth to publish live.',
            })
            .where(eq(ebayListings.id, listing.id));
          executionResult = {
            listingId: listing.id,
            status: 'approved',
            note: 'Approved; connect eBay UK OAuth in Marketplace tab to push live.',
          };
        }
      }
    } else if (
      approval.actionType === 'exceptional_refund' &&
      approval.entityType === 'return_request'
    ) {
      const retId = Number(approval.entityId);
      const [ret] = await db.select().from(returnRequests).where(eq(returnRequests.id, retId));
      if (ret) {
        await db.transaction(async (tx) => {
          await tx
            .update(returnRequests)
            .set({
              status: 'refund_completed',
              approvedRefundGbp: ret.recommendedRefundGbp,
              approvedBy: req.dbUser!.id,
              refundedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(returnRequests.id, ret.id));

          await tx.insert(financialTransactions).values({
            transactionRef: `TX-REF-${ret.returnRef}`,
            type: 'refund',
            direction: 'outflow',
            amountGbp: ret.recommendedRefundGbp,
            referenceType: 'return_request',
            referenceId: ret.returnRef,
            description: `Approved customer refund for ${ret.returnRef}`,
          });

          if (ret.conditionGrade === 'resalable') {
            const items = await tx
              .select()
              .from(orderItems)
              .where(eq(orderItems.orderId, ret.orderId));
            for (const item of items) {
              const [inv] = await tx
                .select()
                .from(inventoryRecords)
                .where(eq(inventoryRecords.productId, item.productId))
                .limit(1);
              if (inv) {
                await tx
                  .update(inventoryRecords)
                  .set({
                    qtyAvailable: inv.qtyAvailable + item.quantity,
                    qtyReturned: inv.qtyReturned + item.quantity,
                  })
                  .where(eq(inventoryRecords.id, inv.id));
              }
            }
          }
        });
        executionResult = { returnRef: ret.returnRef, refundIssuedGbp: ret.recommendedRefundGbp };
      }
    }
  }

  const [updated] = await db
    .update(approvalRequests)
    .set({
      status: parsed.data.decision === 'approved' ? 'executed' : 'rejected',
      decisionNotes: parsed.data.notes ?? null,
      decidedBy: req.dbUser!.id,
      decidedAt: new Date(),
      executionResult,
    })
    .where(eq(approvalRequests.id, id))
    .returning();

  await logAudit({
    userId: req.dbUser!.id,
    userEmail: req.dbUser!.email,
    action: `APPROVAL_${parsed.data.decision.toUpperCase()}`,
    entityType: 'approval_request',
    entityId: id,
    details: { title: approval.title, executionResult },
  });

  res.json(updated);
});

apiRouter.get('/automation', requireAnyPermission(['automation:read', 'products:read']), async (_req: AuthRequest, res: Response) => {
  const jobs = await db.select().from(automationJobs).orderBy(automationJobs.id);
  res.json({ jobs });
});

apiRouter.post('/automation/:jobKey/run', requirePermission('automation:manage'), async (req: AuthRequest, res: Response) => {
  try {
    const result = await executeAutomationJob({
      jobKey: req.params.jobKey,
      userEmail: req.dbUser!.email,
      userId: req.dbUser!.id,
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Automation job failed' });
  }
});

apiRouter.post('/automation/:jobKey/toggle', requirePermission('automation:manage'), async (req: AuthRequest, res: Response) => {
  const [job] = await db
    .select()
    .from(automationJobs)
    .where(eq(automationJobs.jobKey, req.params.jobKey));
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const [updated] = await db
    .update(automationJobs)
    .set({ enabled: !job.enabled, updatedAt: new Date() })
    .where(eq(automationJobs.id, job.id))
    .returning();
  res.json(updated);
});

apiRouter.get('/notifications', async (req: AuthRequest, res: Response) => {
  const rows = await db
    .select()
    .from(notifications)
    .where(or(eq(notifications.userId, req.dbUser!.id), isNull(notifications.userId)))
    .orderBy(desc(notifications.id))
    .limit(50);
  res.json({ notifications: rows });
});

apiRouter.post('/notifications/mark-read', async (req: AuthRequest, res: Response) => {
  await db
    .update(notifications)
    .set({ isRead: true })
    .where(
      and(
        eq(notifications.isRead, false),
        or(eq(notifications.userId, req.dbUser!.id), isNull(notifications.userId))
      )
    );
  res.json({ ok: true });
});

apiRouter.get('/audit-logs', requirePermission('audit:read'), async (_req: AuthRequest, res: Response) => {
  const logs = await db.select().from(auditLogs).orderBy(desc(auditLogs.id)).limit(100);
  res.json({ logs });
});
