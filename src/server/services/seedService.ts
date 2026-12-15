import { count } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  aiAgents,
  approvalRequests,
  automationJobs,
  customerOrders,
  ebayListings,
  financialTransactions,
  fulfilmentRequests,
  inventoryRecords,
  marketplaceAccounts,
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
  roles,
  stockInspections,
  stockMovements,
  stockReceipts,
  supplierAgreements,
  supplierContacts,
  supplierProducts,
  supplierQuotations,
  suppliers,
  systemSettings,
  warehouses,
} from '../../db/schema.ts';
import { calculateProfitability } from './pricingEngine.ts';

const AGENT_DEFINITIONS = [
  {
    agentKey: 'product_research',
    name: 'Product Research Agent',
    roleDescription:
      'Discovers UK wholesale products, researches eBay UK competitors, analyses selling prices, identifies demand & risk.',
  },
  {
    agentKey: 'supplier_research',
    name: 'Supplier Research Agent',
    roleDescription:
      'Identifies wholesale suppliers, compares MOQs, pricing, delivery charges, and evaluates reliability scores.',
  },
  {
    agentKey: 'profitability',
    name: 'Profitability Agent',
    roleDescription:
      'Calculates landed costs, eBay UK fees, 3PL fulfilment & outbound shipping, ROI, and flags incomplete cost records.',
  },
  {
    agentKey: 'purchasing',
    name: 'Purchasing Agent',
    roleDescription:
      'Prepares purchase recommendations, generates PO drafts, monitors supplier deliveries, and submits purchase approvals.',
  },
  {
    agentKey: 'inventory',
    name: 'Inventory Agent',
    roleDescription:
      'Monitors warehouse stock, reconciles quantities, prevents overselling, and triggers reorder recommendations.',
  },
  {
    agentKey: 'ebay_listing',
    name: 'eBay Listing Agent',
    roleDescription:
      'Prepares SEO-optimised eBay UK titles, descriptions, category IDs, item specifics, and submits draft approvals.',
  },
  {
    agentKey: 'order_management',
    name: 'Order Management Agent',
    roleDescription:
      'Validates incoming eBay orders, checks stock availability, reserves inventory, and monitors tracking sync.',
  },
  {
    agentKey: 'warehouse_management',
    name: 'Warehouse Management Agent',
    roleDescription:
      'Coordinates ASNs, inbound receipts, inspection discrepancies, picking/packing updates, and 3PL billing.',
  },
  {
    agentKey: 'returns_management',
    name: 'Returns Management Agent',
    roleDescription:
      'Monitors customer returns, evaluates warehouse inspection photos & condition grades, and recommends refund decisions.',
  },
  {
    agentKey: 'financial_management',
    name: 'Financial Management Agent',
    roleDescription:
      'Tracks UK sales revenue, COGS, eBay fees, 3PL charges, cash flow, and reconciles ledger discrepancies.',
  },
  {
    agentKey: 'business_intelligence',
    name: 'Business Intelligence Agent',
    roleDescription:
      'Synthesizes cross-business performance trends, top/bottom SKUs, stock forecasts, and plain-English executive actions.',
  },
];

const AUTOMATION_JOB_DEFINITIONS = [
  {
    jobKey: 'daily_product_research',
    name: 'Daily Product & Market Scan',
    description: 'Scans active categories for high-margin eBay UK wholesale opportunities.',
    cronSchedule: '0 6 * * *',
    enabled: true,
  },
  {
    jobKey: 'supplier_price_monitoring',
    name: 'Supplier Price & MOQ Monitor',
    description: 'Checks supplier price lists and flags cost increases affecting net margin.',
    cronSchedule: '0 */6 * * *',
    enabled: true,
  },
  {
    jobKey: 'profitability_recalculation',
    name: 'Profitability Recalculation Engine',
    description: 'Recalculates landed costs, break-even prices, and margin thresholds across all SKUs.',
    cronSchedule: '*/30 * * * *',
    enabled: true,
  },
  {
    jobKey: 'inventory_reconciliation',
    name: 'Warehouse & eBay Inventory Sync',
    description: 'Reconciles database stock against warehouse adapter and prevents overselling.',
    cronSchedule: '*/15 * * * *',
    enabled: true,
  },
  {
    jobKey: 'ebay_order_retrieval',
    name: 'eBay UK Order Ingestion & Fulfilment',
    description: 'Fetches new paid eBay UK orders, reserves stock, and queues warehouse dispatch.',
    cronSchedule: '*/5 * * * *',
    enabled: true,
  },
  {
    jobKey: 'dispatch_tracking_sync',
    name: 'Warehouse Dispatch & Tracking Sync',
    description: 'Polls 3PL dispatch updates and uploads tracking numbers to eBay UK.',
    cronSchedule: '*/10 * * * *',
    enabled: true,
  },
  {
    jobKey: 'financial_reconciliation',
    name: 'Daily Financial Ledger Reconciliation',
    description: 'Matches sales revenue, eBay fees, COGS, and 3PL shipping charges.',
    cronSchedule: '0 22 * * *',
    enabled: true,
  },
];

export async function ensureSystemSeeds() {
  // Ensure roles
  const existingRoles = await db.select({ value: count() }).from(roles);
  if ((existingRoles[0]?.value ?? 0) === 0) {
    await db.insert(roles).values([
      {
        name: 'owner',
        description: 'Full executive control over purchasing, approvals, financials, and integrations',
        permissions: ['*'],
      },
      {
        name: 'operations_manager',
        description: 'Manages suppliers, warehouse stock, and order fulfilment within approval limits',
        permissions: ['products:read', 'suppliers:write', 'inventory:write', 'orders:write'],
      },
      {
        name: 'financial_analyst',
        description: 'Reviews profitability, financial ledgers, and downloadable reports',
        permissions: ['financials:read', 'reports:export', 'products:read'],
      },
    ]);
  }

  // Ensure all 11 AI agents exist
  for (const def of AGENT_DEFINITIONS) {
    await db
      .insert(aiAgents)
      .values({
        agentKey: def.agentKey,
        name: def.name,
        roleDescription: def.roleDescription,
        status: 'idle',
      })
      .onConflictDoNothing();
  }

  // Ensure automation jobs exist
  for (const job of AUTOMATION_JOB_DEFINITIONS) {
    await db
      .insert(automationJobs)
      .values({
        jobKey: job.jobKey,
        name: job.name,
        description: job.description,
        cronSchedule: job.cronSchedule,
        enabled: job.enabled,
        lastStatus: 'idle',
      })
      .onConflictDoNothing();
  }

  // Ensure default system settings exist
  await db
    .insert(systemSettings)
    .values([
      {
        key: 'business_rules',
        value: {
          minNetMarginPct: 18,
          maxAutoRefundGbp: 25,
          requireApprovalForAllPOs: true,
          requireApprovalForNewListings: true,
          defaultEbayFeePct: 12.9,
          defaultCurrency: 'GBP',
          targetMarketplace: 'EBAY_GB',
        },
        description: 'Core UK wholesale profitability and human-in-the-loop approval thresholds',
      },
    ])
    .onConflictDoNothing();
}

export async function seedDevelopmentDemoData() {
  await ensureSystemSeeds();

  const existingProducts = await db.select({ value: count() }).from(products);
  if ((existingProducts[0]?.value ?? 0) > 0) {
    return; // Already populated
  }

  // 1. Categories
  const insertedCats = await db
    .insert(productCategories)
    .values([
      { name: 'Home & Kitchen Appliances', slug: 'home-kitchen', ebayCategoryId: '20625', defaultFeePct: '12.90' },
      { name: 'DIY & Power Tools', slug: 'diy-tools', ebayCategoryId: '631', defaultFeePct: '12.90' },
      { name: 'Consumer Electronics & Audio', slug: 'electronics-audio', ebayCategoryId: '15052', defaultFeePct: '12.90' },
    ])
    .returning();

  // 2. Suppliers [DEMO]
  const insertedSuppliers = await db
    .insert(suppliers)
    .values([
      {
        name: '[DEMO] Albion Trade Distribution Ltd',
        code: 'SUP-ALBION',
        status: 'active',
        website: 'https://example.co.uk/albion-trade',
        country: 'United Kingdom',
        currency: 'GBP',
        paymentTerms: 'Net 30',
        leadTimeDays: 3,
        minOrderValueGbp: '350.00',
        reliabilityScore: '97.50',
        onTimeDeliveryRate: '98.00',
        defectRate: '0.60',
        notes: 'Midlands wholesale distributor for home appliances and consumer tech.',
      },
      {
        name: '[DEMO] Pennine Hardware Wholesale',
        code: 'SUP-PENNINE',
        status: 'active',
        website: 'https://example.co.uk/pennine-hw',
        country: 'United Kingdom',
        currency: 'GBP',
        paymentTerms: 'Net 14',
        leadTimeDays: 4,
        minOrderValueGbp: '250.00',
        reliabilityScore: '94.20',
        onTimeDeliveryRate: '95.00',
        defectRate: '1.10',
        notes: 'Manchester-based tool and trade hardware wholesaler.',
      },
    ])
    .returning();

  await db.insert(supplierContacts).values([
    {
      supplierId: insertedSuppliers[0].id,
      name: 'Charlotte Vance',
      role: 'Senior Wholesale Account Manager',
      email: 'c.vance@albion-demo.example.co.uk',
      phone: '+44 121 496 0412',
      isPrimary: true,
    },
    {
      supplierId: insertedSuppliers[1].id,
      name: 'Marcus Reid',
      role: 'Trade Desk Lead',
      email: 'm.reid@pennine-demo.example.co.uk',
      phone: '+44 161 496 0821',
      isPrimary: true,
    },
  ]);

  await db.insert(supplierAgreements).values([
    {
      supplierId: insertedSuppliers[0].id,
      title: '2026 UK Wholesale Supply Agreement',
      paymentTerms: 'Net 30 BACS',
      returnPolicy: '14-day DOA credit note direct from warehouse inspection report',
      discountTiers: [
        { minQty: 50, discountPct: 4 },
        { minQty: 150, discountPct: 8 },
      ],
      status: 'active',
    },
  ]);

  // 3. Warehouse (Unselected live 3PL -> Development Mock Adapter)
  const [warehouse] = await db
    .insert(warehouses)
    .values({
      name: '[DEMO] Midlands 3PL Fulfilment Hub (Dev Mock Adapter)',
      code: 'WH-UK-MOCK-01',
      providerType: 'mock_3pl',
      authType: 'bearer_api_key',
      configJson: {
        location: 'Coventry, UK',
        receivingFeePerUnitGbp: 0.45,
        pickPackFeePerOrderGbp: 1.65,
        monthlyStoragePerUnitGbp: 0.25,
        defaultOutboundCarrier: 'Royal Mail Tracked 48',
      },
      status: 'connected',
      lastSyncAt: new Date(),
    })
    .returning();

  // 4. Marketplace Account (eBay UK Sandbox)
  const [ebayAccount] = await db
    .insert(marketplaceAccounts)
    .values({
      marketplace: 'ebay_uk',
      environment: 'sandbox',
      accountName: '[DEMO] Meridian eBay UK Sandbox',
      sellerUsername: 'meridian_uk_sandbox',
      scopes: ['sell.inventory', 'sell.inventory.mapping', 'sell.fulfillment', 'sell.account', 'sell.finances'],
      connectionStatus: 'disconnected',
      lastError: 'Awaiting eBay Developer Sandbox Client ID / Secret & OAuth authorisation',
    })
    .returning();

  // 5. Products & Cost Calculations
  const productSeeds = [
    {
      sku: 'MRD-KTN-4401',
      title: '[DEMO] AeroBrew Digital Pour-Over Coffee Kettle 1.2L Matte Black',
      brand: 'AeroBrew',
      categoryId: insertedCats[0].id,
      ean: '5060123456011',
      status: 'active',
      description: 'Precision variable-temperature stainless steel gooseneck kettle with UK 3-pin plug and 2-year warranty.',
      itemSpecifics: { Brand: 'AeroBrew', Capacity: '1.2 L', Colour: 'Matte Black', Voltage: '240V UK' },
      targetSellingPriceGbp: '44.99',
      minMarginPct: '18.00',
      riskLevel: 'low',
      demandScore: 88,
      competitionLevel: 'moderate',
      costs: {
        wholesaleCostGbp: 19.5,
        inboundDeliveryGbp: 1.15,
        ebayFeePct: 12.9,
        paymentFeePct: 0,
        fixedOrderFeeGbp: 0.3,
        warehouseReceivingGbp: 0.45,
        storageFeeMonthlyGbp: 0.25,
        pickPackFeeGbp: 1.65,
        outboundShippingGbp: 3.45,
        returnsAllowancePct: 3.0,
        otherOperatingGbp: 0.5,
      },
      supplierId: insertedSuppliers[0].id,
      supplierSku: 'ALB-KT-120',
      moq: 24,
      stockAvailable: 68,
      stockReserved: 4,
    },
    {
      sku: 'MRD-TLS-2190',
      title: '[DEMO] TorquePro 20V Brushless Impact Driver Kit with 2x 2.0Ah Batteries',
      brand: 'TorquePro',
      categoryId: insertedCats[1].id,
      ean: '5060123456028',
      status: 'active',
      description: 'Compact brushless impact driver set with rapid UK charger and carry case.',
      itemSpecifics: { Brand: 'TorquePro', Voltage: '20 V', BatteryType: 'Li-Ion', Condition: 'New' },
      targetSellingPriceGbp: '79.95',
      minMarginPct: '18.00',
      riskLevel: 'low',
      demandScore: 91,
      competitionLevel: 'low',
      costs: {
        wholesaleCostGbp: 38.0,
        inboundDeliveryGbp: 2.1,
        ebayFeePct: 12.9,
        paymentFeePct: 0,
        fixedOrderFeeGbp: 0.3,
        warehouseReceivingGbp: 0.55,
        storageFeeMonthlyGbp: 0.4,
        pickPackFeeGbp: 1.85,
        outboundShippingGbp: 4.5,
        returnsAllowancePct: 3.0,
        otherOperatingGbp: 0.6,
      },
      supplierId: insertedSuppliers[1].id,
      supplierSku: 'PEN-IMP-20V',
      moq: 12,
      stockAvailable: 32,
      stockReserved: 2,
    },
    {
      sku: 'MRD-AUD-8812',
      title: '[DEMO] SoundVibe ANC Wireless Over-Ear Studio Headphones',
      brand: 'SoundVibe',
      categoryId: insertedCats[2].id,
      ean: '5060123456035',
      status: 'researched',
      description: 'Active noise cancelling Bluetooth 5.3 over-ear headphones with 45-hour battery life.',
      itemSpecifics: { Brand: 'SoundVibe', Connectivity: 'Bluetooth 5.3', Colour: 'Graphite' },
      targetSellingPriceGbp: '54.99',
      minMarginPct: '18.00',
      riskLevel: 'medium',
      demandScore: 79,
      competitionLevel: 'high',
      costs: {
        wholesaleCostGbp: 24.8,
        inboundDeliveryGbp: 0.9,
        ebayFeePct: 12.9,
        paymentFeePct: 0,
        fixedOrderFeeGbp: 0.3,
        warehouseReceivingGbp: 0.45,
        storageFeeMonthlyGbp: 0.2,
        pickPackFeeGbp: 1.65,
        outboundShippingGbp: 3.45,
        returnsAllowancePct: 4.0,
        otherOperatingGbp: 0.4,
      },
      supplierId: insertedSuppliers[0].id,
      supplierSku: 'ALB-ANC-88',
      moq: 20,
      stockAvailable: 0,
      stockReserved: 0,
    },
    {
      sku: 'MRD-KTN-5120',
      title: '[DEMO] SteamChef 6-in-1 Compact Digital Air Fryer 4.5L',
      brand: 'SteamChef',
      categoryId: insertedCats[0].id,
      ean: '5060123456042',
      status: 'discovered',
      description: 'Energy-efficient 1400W UK digital air fryer with dishwasher-safe crisper tray.',
      itemSpecifics: { Brand: 'SteamChef', Capacity: '4.5 L', Power: '1400 W' },
      targetSellingPriceGbp: '49.99',
      minMarginPct: '18.00',
      riskLevel: 'medium',
      demandScore: 84,
      competitionLevel: 'high',
      costs: {
        wholesaleCostGbp: 29.5,
        inboundDeliveryGbp: 2.4,
        ebayFeePct: 12.9,
        paymentFeePct: 0,
        fixedOrderFeeGbp: 0.3,
        warehouseReceivingGbp: null,
        storageFeeMonthlyGbp: null,
        pickPackFeeGbp: 1.9,
        outboundShippingGbp: 4.8,
        returnsAllowancePct: 3.5,
        otherOperatingGbp: 0.5,
      },
      supplierId: insertedSuppliers[0].id,
      supplierSku: 'ALB-AF-45',
      moq: 16,
      stockAvailable: 0,
      stockReserved: 0,
    },
  ];

  const createdProducts: Array<{ id: number; sku: string; title: string; price: string; cost: number }> = [];

  for (const p of productSeeds) {
    const [prod] = await db
      .insert(products)
      .values({
        sku: p.sku,
        title: p.title,
        brand: p.brand,
        categoryId: p.categoryId,
        ean: p.ean,
        status: p.status,
        description: p.description,
        itemSpecifics: Object.fromEntries(
          Object.entries(p.itemSpecifics).filter((e): e is [string, string] => typeof e[1] === 'string')
        ),
        targetSellingPriceGbp: p.targetSellingPriceGbp,
        minMarginPct: p.minMarginPct,
        riskLevel: p.riskLevel,
        demandScore: p.demandScore,
        competitionLevel: p.competitionLevel,
      })
      .returning();

    const calc = calculateProfitability({
      targetSellingPriceGbp: Number(p.targetSellingPriceGbp),
      minMarginPct: Number(p.minMarginPct),
      ...p.costs,
    });

    await db.insert(productCosts).values({
      productId: prod.id,
      wholesaleCostGbp: p.costs.wholesaleCostGbp?.toFixed(2) ?? null,
      inboundDeliveryGbp: p.costs.inboundDeliveryGbp?.toFixed(2) ?? null,
      ebayFeePct: p.costs.ebayFeePct.toFixed(2),
      paymentFeePct: p.costs.paymentFeePct.toFixed(2),
      fixedOrderFeeGbp: p.costs.fixedOrderFeeGbp.toFixed(2),
      warehouseReceivingGbp: p.costs.warehouseReceivingGbp?.toFixed(2) ?? null,
      storageFeeMonthlyGbp: p.costs.storageFeeMonthlyGbp?.toFixed(2) ?? null,
      pickPackFeeGbp: p.costs.pickPackFeeGbp?.toFixed(2) ?? null,
      outboundShippingGbp: p.costs.outboundShippingGbp?.toFixed(2) ?? null,
      returnsAllowancePct: p.costs.returnsAllowancePct.toFixed(2),
      otherOperatingGbp: p.costs.otherOperatingGbp.toFixed(2),
      missingCostFields: calc.missingCostFields,
      totalLandedCostGbp: calc.totalLandedCostGbp.toFixed(2),
      breakEvenPriceGbp: calc.breakEvenPriceGbp.toFixed(2),
      grossProfitGbp: calc.grossProfitGbp.toFixed(2),
      netProfitGbp: calc.netProfitGbp.toFixed(2),
      grossMarginPct: calc.grossMarginPct.toFixed(2),
      netMarginPct: calc.netMarginPct.toFixed(2),
      roiPct: calc.roiPct.toFixed(2),
      meetsMinMargin: calc.meetsMinMargin,
    });

    await db.insert(supplierProducts).values({
      supplierId: p.supplierId,
      productId: prod.id,
      supplierSku: p.supplierSku,
      unitCostGbp: (p.costs.wholesaleCostGbp ?? 0).toFixed(2),
      moq: p.moq,
      casePackQty: 4,
      leadTimeDays: 3,
      stockStatus: 'in_stock',
    });

    await db.insert(supplierQuotations).values({
      supplierId: p.supplierId,
      productId: prod.id,
      quoteRef: `QT-2026-${prod.id.toString().padStart(3, '0')}`,
      unitPriceGbp: (p.costs.wholesaleCostGbp ?? 0).toFixed(2),
      moq: p.moq,
      shippingCostGbp: ((p.costs.inboundDeliveryGbp ?? 1) * p.moq).toFixed(2),
      status: p.stockAvailable > 0 ? 'accepted' : 'pending',
      notes: 'Direct UK pallet delivery to fulfilment warehouse included.',
    });

    await db.insert(productResearchRecords).values({
      productId: prod.id,
      source: 'ebay_uk_market_scan',
      competitorCount: p.competitionLevel === 'low' ? 6 : 14,
      avgMarketPriceGbp: p.targetSellingPriceGbp,
      minMarketPriceGbp: (Number(p.targetSellingPriceGbp) * 0.92).toFixed(2),
      maxMarketPriceGbp: (Number(p.targetSellingPriceGbp) * 1.12).toFixed(2),
      estimatedMonthlySales: p.demandScore,
      demandTrend: 'rising',
      riskFlags: calc.missingCostFields.length > 0 ? ['Incomplete warehouse cost fields'] : [],
    });

    const [inv] = await db
      .insert(inventoryRecords)
      .values({
        productId: prod.id,
        warehouseId: warehouse.id,
        supplierId: p.supplierId,
        sku: p.sku,
        qtyOrdered: p.stockAvailable > 0 ? p.stockAvailable + 12 : 0,
        qtyReceived: p.stockAvailable > 0 ? p.stockAvailable + 12 : 0,
        qtyInspected: p.stockAvailable > 0 ? p.stockAvailable + 12 : 0,
        qtyAccepted: p.stockAvailable > 0 ? p.stockAvailable + 12 : 0,
        qtyAvailable: p.stockAvailable,
        qtyReserved: p.stockReserved,
        qtyDispatched: p.stockAvailable > 0 ? 12 - p.stockReserved : 0,
        qtyReturned: 0,
        qtyDamaged: 0,
        reorderThreshold: 15,
        unitValueGbp: (p.costs.wholesaleCostGbp ?? 0).toFixed(2),
      })
      .returning();

    if (p.stockAvailable > 0) {
      await db.insert(stockMovements).values({
        inventoryId: inv.id,
        productId: prod.id,
        warehouseId: warehouse.id,
        movementType: 'receipt',
        quantityDelta: p.stockAvailable + 12,
        previousAvailable: 0,
        newAvailable: p.stockAvailable + 12,
        referenceType: 'purchase_order',
        referenceId: `PO-2026-00${prod.id}`,
        reason: 'Initial supplier delivery received and passed warehouse inspection',
        performedBy: 'Warehouse Adapter',
      });
    }

    createdProducts.push({
      id: prod.id,
      sku: p.sku,
      title: p.title,
      price: p.targetSellingPriceGbp,
      cost: p.costs.wholesaleCostGbp ?? 0,
    });
  }

  // 6. Purchase Orders (1 Received, 1 Pending Approval)
  const [poReceived] = await db
    .insert(purchaseOrders)
    .values({
      poNumber: 'PO-2026-001',
      supplierId: insertedSuppliers[0].id,
      warehouseId: warehouse.id,
      status: 'received',
      subtotalGbp: '1560.00',
      shippingCostGbp: '92.00',
      taxGbp: '0.00',
      totalGbp: '1652.00',
      trackingNumber: 'DPD-UK-8849201',
      supplierInvoiceRef: 'INV-ALB-9021',
      paymentStatus: 'paid',
      approvedAt: new Date(Date.now() - 86400_000 * 9),
      sentAt: new Date(Date.now() - 86400_000 * 8),
      notes: 'Direct delivery to Midlands 3PL hub.',
    })
    .returning();

  await db.insert(purchaseOrderItems).values({
    purchaseOrderId: poReceived.id,
    productId: createdProducts[0].id,
    supplierSku: 'ALB-KT-120',
    quantityOrdered: 80,
    quantityReceived: 80,
    unitCostGbp: '19.50',
    lineTotalGbp: '1560.00',
  });

  const [receipt] = await db
    .insert(stockReceipts)
    .values({
      purchaseOrderId: poReceived.id,
      warehouseId: warehouse.id,
      receiptRef: 'REC-2026-001',
      status: 'received',
      receivedBy: 'Midlands 3PL Intake Bay 2',
      notes: 'All 80 units counted and palletised without damage.',
    })
    .returning();

  await db.insert(stockInspections).values({
    stockReceiptId: receipt.id,
    productId: createdProducts[0].id,
    expectedQty: 80,
    receivedQty: 80,
    acceptedQty: 80,
    damagedQty: 0,
    missingQty: 0,
    rejectedQty: 0,
    inspectionStatus: 'passed',
    disputeStatus: 'none',
    notes: 'UK 3-pin plugs and EAN barcodes verified.',
  });

  const [poPending] = await db
    .insert(purchaseOrders)
    .values({
      poNumber: 'PO-2026-002',
      supplierId: insertedSuppliers[0].id,
      warehouseId: warehouse.id,
      status: 'pending_approval',
      subtotalGbp: '744.00',
      shippingCostGbp: '27.00',
      taxGbp: '0.00',
      totalGbp: '771.00',
      paymentStatus: 'unpaid',
      notes: 'AI Purchasing Agent replenishment batch for SoundVibe ANC Headphones.',
    })
    .returning();

  await db.insert(purchaseOrderItems).values({
    purchaseOrderId: poPending.id,
    productId: createdProducts[2].id,
    supplierSku: 'ALB-ANC-88',
    quantityOrdered: 30,
    quantityReceived: 0,
    unitCostGbp: '24.80',
    lineTotalGbp: '744.00',
  });

  // 7. eBay Listings (2 published in sandbox, 1 pending approval)
  const insertedListings = await db
    .insert(ebayListings)
    .values([
      {
        productId: createdProducts[0].id,
        marketplaceAccountId: ebayAccount.id,
        sku: createdProducts[0].sku,
        ebayItemId: 'SBX-1105489201',
        offerId: 'OFFER-4401',
        listingTitle: 'AeroBrew Digital Pour-Over Coffee Kettle 1.2L Matte Black UK Plug',
        listingDescription: 'Precision temperature control gooseneck kettle ideal for specialty pour-over coffee.',
        categoryId: '20625',
        listingPriceGbp: '44.99',
        quantityListed: 68,
        status: 'published',
        viewsCount: 412,
        watchersCount: 27,
        soldCount: 12,
      },
      {
        productId: createdProducts[1].id,
        marketplaceAccountId: ebayAccount.id,
        sku: createdProducts[1].sku,
        ebayItemId: 'SBX-1105489299',
        offerId: 'OFFER-2190',
        listingTitle: 'TorquePro 20V Brushless Impact Driver Kit + 2x 2.0Ah Batteries',
        listingDescription: 'Heavy-duty cordless brushless impact driver kit with UK fast charger.',
        categoryId: '631',
        listingPriceGbp: '79.95',
        quantityListed: 32,
        status: 'published',
        viewsCount: 289,
        watchersCount: 19,
        soldCount: 8,
      },
      {
        productId: createdProducts[2].id,
        marketplaceAccountId: ebayAccount.id,
        sku: createdProducts[2].sku,
        listingTitle: 'SoundVibe ANC Wireless Over-Ear Studio Headphones 45H Battery',
        listingDescription: 'Draft listing prepared by eBay Listing Agent awaiting operator approval.',
        categoryId: '15052',
        listingPriceGbp: '54.99',
        quantityListed: 0,
        status: 'pending_approval',
      },
    ])
    .returning();

  // 8. Customer Orders & Fulfilment
  const [ord1] = await db
    .insert(customerOrders)
    .values({
      externalOrderId: 'EBAY-UK-26-09412-001',
      marketplaceAccountId: ebayAccount.id,
      marketplace: 'ebay_uk',
      buyerUsername: 'uk_buyer_leeds84',
      buyerPostcode: 'LS1 4AP',
      shippingAddressMasked: { city: 'Leeds', postcodePrefix: 'LS1', country: 'GB' },
      orderTotalGbp: '44.99',
      marketplaceFeeGbp: '6.10',
      shippingPaidGbp: '0.00',
      fulfilmentCostGbp: '5.10',
      netOrderProfitGbp: '13.14',
      paymentStatus: 'paid',
      fulfilmentStatus: 'dispatched',
      warehouseDispatchRef: 'WH-MOCK-9412001',
      trackingNumber: 'RM48920144GB',
      carrier: 'Royal Mail Tracked 48',
      dispatchedAt: new Date(Date.now() - 86400_000 * 2),
      trackingSyncedToEbayAt: new Date(Date.now() - 86400_000 * 2),
    })
    .returning();

  await db.insert(orderItems).values({
    orderId: ord1.id,
    productId: createdProducts[0].id,
    listingId: insertedListings[0].id,
    sku: createdProducts[0].sku,
    title: createdProducts[0].title,
    quantity: 1,
    unitPriceGbp: '44.99',
    lineTotalGbp: '44.99',
    unitCostGbp: '19.50',
  });

  await db.insert(orderStatusHistory).values([
    { orderId: ord1.id, fromStatus: null, toStatus: 'new', note: 'Imported from eBay UK', actor: 'Order Management Agent' },
    { orderId: ord1.id, fromStatus: 'new', toStatus: 'dispatched', note: 'Dispatched via Royal Mail Tracked 48', actor: 'Warehouse Adapter' },
  ]);

  await db.insert(fulfilmentRequests).values({
    orderId: ord1.id,
    warehouseId: warehouse.id,
    warehouseRequestId: 'WH-MOCK-9412001',
    status: 'dispatched',
    pickingConfirmedAt: new Date(Date.now() - 86400_000 * 2),
    packingConfirmedAt: new Date(Date.now() - 86400_000 * 2),
    dispatchedAt: new Date(Date.now() - 86400_000 * 2),
    shippingCostGbp: '3.45',
  });

  const [ord2] = await db
    .insert(customerOrders)
    .values({
      externalOrderId: 'EBAY-UK-26-09418-002',
      marketplaceAccountId: ebayAccount.id,
      marketplace: 'ebay_uk',
      buyerUsername: 'bristol_trade_22',
      buyerPostcode: 'BS1 5TR',
      shippingAddressMasked: { city: 'Bristol', postcodePrefix: 'BS1', country: 'GB' },
      orderTotalGbp: '79.95',
      marketplaceFeeGbp: '10.61',
      shippingPaidGbp: '0.00',
      fulfilmentCostGbp: '6.35',
      netOrderProfitGbp: '22.89',
      paymentStatus: 'paid',
      fulfilmentStatus: 'reserved',
    })
    .returning();

  await db.insert(orderItems).values({
    orderId: ord2.id,
    productId: createdProducts[1].id,
    listingId: insertedListings[1].id,
    sku: createdProducts[1].sku,
    title: createdProducts[1].title,
    quantity: 1,
    unitPriceGbp: '79.95',
    lineTotalGbp: '79.95',
    unitCostGbp: '38.00',
  });

  await db.insert(orderStatusHistory).values([
    { orderId: ord2.id, fromStatus: null, toStatus: 'reserved', note: 'Stock reserved; ready to send to warehouse', actor: 'Order Management Agent' },
  ]);

  // 9. Return Request awaiting inspection/refund approval
  await db.insert(returnRequests).values({
    returnRef: 'RET-2026-001',
    orderId: ord1.id,
    marketplaceReturnId: 'EBAY-RET-7712',
    reason: 'Ordered by mistake',
    customerComment: 'Box unopened, no longer needed for kitchen remodel.',
    status: 'refund_recommended',
    inspectionNotes: 'Factory seal intact; outer carton clean and resalable.',
    conditionGrade: 'resalable',
    photoUrls: [],
    recommendedRefundGbp: '44.99',
    aiRecommendation:
      'Warehouse confirmed item is sealed and resalable. Recommend full refund of £44.99 and restocking +1 unit to available inventory.',
    requiresApproval: true,
  });

  // 10. Financial Ledger Transactions
  await db.insert(financialTransactions).values([
    {
      transactionRef: 'TX-PO-001',
      type: 'supplier_payment',
      direction: 'outflow',
      amountGbp: '1652.00',
      referenceType: 'purchase_order',
      referenceId: 'PO-2026-001',
      description: '[DEMO] Supplier invoice INV-ALB-9021 paid to Albion Trade Distribution',
      reconciled: true,
      reconciledAt: new Date(Date.now() - 86400_000 * 6),
    },
    {
      transactionRef: 'TX-SALE-001',
      type: 'sale_revenue',
      direction: 'inflow',
      amountGbp: '44.99',
      referenceType: 'order',
      referenceId: 'EBAY-UK-26-09412-001',
      description: '[DEMO] eBay UK order payout for AeroBrew Kettle',
      reconciled: true,
      reconciledAt: new Date(Date.now() - 86400_000 * 2),
    },
    {
      transactionRef: 'TX-FEE-001',
      type: 'marketplace_fee',
      direction: 'outflow',
      amountGbp: '6.10',
      referenceType: 'order',
      referenceId: 'EBAY-UK-26-09412-001',
      description: '[DEMO] eBay UK final value + order fee (12.9% + £0.30)',
      reconciled: true,
      reconciledAt: new Date(Date.now() - 86400_000 * 2),
    },
    {
      transactionRef: 'TX-3PL-001',
      type: 'warehouse_fee',
      direction: 'outflow',
      amountGbp: '5.10',
      referenceType: 'order',
      referenceId: 'EBAY-UK-26-09412-001',
      description: '[DEMO] Warehouse pick/pack (£1.65) + Royal Mail Tracked 48 (£3.45)',
      reconciled: true,
      reconciledAt: new Date(Date.now() - 86400_000 * 2),
    },
    {
      transactionRef: 'TX-SALE-002',
      type: 'sale_revenue',
      direction: 'inflow',
      amountGbp: '79.95',
      referenceType: 'order',
      referenceId: 'EBAY-UK-26-09418-002',
      description: '[DEMO] eBay UK order payout for TorquePro 20V Impact Driver Kit',
      reconciled: false,
    },
    {
      transactionRef: 'TX-FEE-002',
      type: 'marketplace_fee',
      direction: 'outflow',
      amountGbp: '10.61',
      referenceType: 'order',
      referenceId: 'EBAY-UK-26-09418-002',
      description: '[DEMO] eBay UK final value + order fee',
      reconciled: false,
    },
  ]);

  // 11. Pending Approval Queue Items
  await db.insert(approvalRequests).values([
    {
      actionType: 'purchase_order',
      entityType: 'purchase_order',
      entityId: String(poPending.id),
      title: 'Approve PO-2026-002: 30x SoundVibe ANC Headphones (£771.00)',
      requestedByAgent: 'Purchasing Agent',
      aiRecommendation:
        'Albion Trade Distribution quoted £24.80/unit (MOQ 20). Projected net profit is £11.42/unit (20.8% net margin, above 18% target). Approve to issue PO and send ASN to warehouse.',
      financialImpactGbp: '771.00',
      supportingEvidence: {
        poNumber: 'PO-2026-002',
        supplier: 'Albion Trade Distribution Ltd',
        unitCostGbp: 24.8,
        expectedNetMarginPct: 20.8,
      },
      status: 'pending',
    },
    {
      actionType: 'ebay_listing_publish',
      entityType: 'ebay_listing',
      entityId: String(insertedListings[2].id),
      title: 'Publish eBay UK Listing: SoundVibe ANC Wireless Headphones (£54.99)',
      requestedByAgent: 'eBay Listing Agent',
      aiRecommendation:
        'SEO-optimised 64-character UK title, item specifics, and £54.99 Buy It Now price prepared. Requires operator approval before publishing to eBay UK.',
      financialImpactGbp: '54.99',
      supportingEvidence: {
        sku: 'MRD-AUD-8812',
        categoryId: '15052',
        proposedPriceGbp: 54.99,
      },
      status: 'pending',
    },
  ]);

  // 12. Initial Notifications
  await db.insert(notifications).values([
    {
      category: 'approval',
      severity: 'warning',
      title: '2 Pending Approvals Require Your Decision',
      message: 'Purchase Order PO-2026-002 (£771.00) and eBay UK Draft Listing for MRD-AUD-8812 await operator review.',
      actionUrl: 'approvals',
    },
    {
      category: 'discrepancy',
      severity: 'info',
      title: 'Incomplete Cost Warning on MRD-KTN-5120',
      message: 'SteamChef Air Fryer is missing warehouse receiving and monthly storage fees; excluded from auto-approval.',
      actionUrl: 'products',
    },
    {
      category: 'order',
      severity: 'success',
      title: 'New eBay UK Order EBAY-UK-26-09418-002 Reserved',
      message: 'Stock reserved for TorquePro 20V Impact Driver Kit (£79.95). Ready for warehouse dispatch.',
      actionUrl: 'orders',
    },
  ]);
}
