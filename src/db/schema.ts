import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// ============================================================================
// 1. USER, RBAC & ADMINISTRATION
// ============================================================================

export const roles = pgTable('roles', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(), // owner, admin, manager, analyst, warehouse_operator
  description: text('description').notNull(),
  permissions: jsonb('permissions').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  roleId: integer('role_id').references(() => roles.id),
  isActive: boolean('is_active').notNull().default(true),
  approvalLimitGbp: numeric('approval_limit_gbp', { precision: 12, scale: 2 }).notNull().default('5000.00'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const userProfiles = pgTable('user_profiles', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  companyName: text('company_name').notNull().default('Meridian Wholesale Ltd'),
  jobTitle: text('job_title').notNull().default('Managing Director'),
  phone: text('phone'),
  timezone: text('timezone').notNull().default('Europe/London'),
  notificationPreferences: jsonb('notification_preferences')
    .$type<Record<string, boolean>>()
    .notNull()
    .default({
      opportunity: true,
      quotation: true,
      approval: true,
      delivery: true,
      discrepancy: true,
      low_stock: true,
      order: true,
      fulfilment_delay: true,
      dispatch: true,
      return: true,
      refund: true,
      integration_error: true,
      financial: true,
      daily_summary: true,
    }),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const systemSettings = pgTable('system_settings', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  description: text('description'),
  updatedBy: integer('updated_by').references(() => users.id),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id),
    userEmail: text('user_email').notNull().default('system'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('audit_logs_entity_idx').on(table.entityType, table.entityId),
    index('audit_logs_created_idx').on(table.createdAt),
  ]
);

// ============================================================================
// 2. SUPPLIERS
// ============================================================================

export const suppliers = pgTable('suppliers', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  status: text('status').notNull().default('active'), // active, pending, suspended
  website: text('website'),
  country: text('country').notNull().default('United Kingdom'),
  currency: text('currency').notNull().default('GBP'),
  paymentTerms: text('payment_terms').notNull().default('Net 30'),
  leadTimeDays: integer('lead_time_days').notNull().default(5),
  minOrderValueGbp: numeric('min_order_value_gbp', { precision: 12, scale: 2 }).notNull().default('250.00'),
  reliabilityScore: numeric('reliability_score', { precision: 5, scale: 2 }).notNull().default('95.00'),
  onTimeDeliveryRate: numeric('on_time_delivery_rate', { precision: 5, scale: 2 }).notNull().default('96.00'),
  defectRate: numeric('defect_rate', { precision: 5, scale: 2 }).notNull().default('1.20'),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const supplierContacts = pgTable('supplier_contacts', {
  id: serial('id').primaryKey(),
  supplierId: integer('supplier_id')
    .references(() => suppliers.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  role: text('role').notNull().default('Account Manager'),
  email: text('email').notNull(),
  phone: text('phone'),
  isPrimary: boolean('is_primary').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const supplierAgreements = pgTable('supplier_agreements', {
  id: serial('id').primaryKey(),
  supplierId: integer('supplier_id')
    .references(() => suppliers.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  paymentTerms: text('payment_terms').notNull(),
  returnPolicy: text('return_policy').notNull(),
  discountTiers: jsonb('discount_tiers').$type<Array<{ minQty: number; discountPct: number }>>().default([]),
  status: text('status').notNull().default('active'),
  effectiveFrom: timestamp('effective_from').defaultNow().notNull(),
  effectiveTo: timestamp('effective_to'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// ============================================================================
// 3. PRODUCT MANAGEMENT & PROFITABILITY
// ============================================================================

export const productCategories = pgTable('product_categories', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  ebayCategoryId: text('ebay_category_id'),
  defaultFeePct: numeric('default_fee_pct', { precision: 5, scale: 2 }).notNull().default('12.90'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const products = pgTable(
  'products',
  {
    id: serial('id').primaryKey(),
    sku: text('sku').notNull().unique(),
    title: text('title').notNull(),
    brand: text('brand').notNull(),
    categoryId: integer('category_id').references(() => productCategories.id),
    ean: text('ean'),
    upc: text('upc'),
    asin: text('asin'),
    status: text('status').notNull().default('discovered'), // discovered, researched, pending_approval, approved, rejected, active, archived
    description: text('description'),
    itemSpecifics: jsonb('item_specifics').$type<Record<string, string>>().notNull().default({}),
    imageUrls: jsonb('image_urls').$type<string[]>().notNull().default([]),
    weightGrams: integer('weight_grams').notNull().default(500),
    dimensionsCm: jsonb('dimensions_cm').$type<{ l: number; w: number; h: number }>().default({ l: 20, w: 15, h: 10 }),
    targetSellingPriceGbp: numeric('target_selling_price_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
    minMarginPct: numeric('min_margin_pct', { precision: 5, scale: 2 }).notNull().default('18.00'),
    riskLevel: text('risk_level').notNull().default('low'), // low, medium, high
    demandScore: integer('demand_score').notNull().default(70),
    competitionLevel: text('competition_level').notNull().default('moderate'),
    createdBy: integer('created_by').references(() => users.id),
    approvedBy: integer('approved_by').references(() => users.id),
    approvedAt: timestamp('approved_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('products_status_idx').on(table.status)]
);

export const productCosts = pgTable('product_costs', {
  id: serial('id').primaryKey(),
  productId: integer('product_id')
    .references(() => products.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  wholesaleCostGbp: numeric('wholesale_cost_gbp', { precision: 12, scale: 2 }),
  inboundDeliveryGbp: numeric('inbound_delivery_gbp', { precision: 12, scale: 2 }),
  ebayFeePct: numeric('ebay_fee_pct', { precision: 5, scale: 2 }).notNull().default('12.90'),
  paymentFeePct: numeric('payment_fee_pct', { precision: 5, scale: 2 }).notNull().default('0.00'),
  fixedOrderFeeGbp: numeric('fixed_order_fee_gbp', { precision: 12, scale: 2 }).notNull().default('0.30'),
  warehouseReceivingGbp: numeric('warehouse_receiving_gbp', { precision: 12, scale: 2 }),
  storageFeeMonthlyGbp: numeric('storage_fee_monthly_gbp', { precision: 12, scale: 2 }),
  pickPackFeeGbp: numeric('pick_pack_fee_gbp', { precision: 12, scale: 2 }),
  outboundShippingGbp: numeric('outbound_shipping_gbp', { precision: 12, scale: 2 }),
  returnsAllowancePct: numeric('returns_allowance_pct', { precision: 5, scale: 2 }).notNull().default('3.00'),
  otherOperatingGbp: numeric('other_operating_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  missingCostFields: jsonb('missing_cost_fields').$type<string[]>().notNull().default([]),
  totalLandedCostGbp: numeric('total_landed_cost_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  breakEvenPriceGbp: numeric('break_even_price_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  grossProfitGbp: numeric('gross_profit_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  netProfitGbp: numeric('net_profit_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  grossMarginPct: numeric('gross_margin_pct', { precision: 6, scale: 2 }).notNull().default('0.00'),
  netMarginPct: numeric('net_margin_pct', { precision: 6, scale: 2 }).notNull().default('0.00'),
  roiPct: numeric('roi_pct', { precision: 6, scale: 2 }).notNull().default('0.00'),
  meetsMinMargin: boolean('meets_min_margin').notNull().default(false),
  calculatedAt: timestamp('calculated_at').defaultNow().notNull(),
});

export const productResearchRecords = pgTable('product_research_records', {
  id: serial('id').primaryKey(),
  productId: integer('product_id')
    .references(() => products.id, { onDelete: 'cascade' })
    .notNull(),
  source: text('source').notNull().default('ebay_uk_market_scan'),
  competitorCount: integer('competitor_count').notNull().default(0),
  avgMarketPriceGbp: numeric('avg_market_price_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  minMarketPriceGbp: numeric('min_market_price_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  maxMarketPriceGbp: numeric('max_market_price_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  estimatedMonthlySales: integer('estimated_monthly_sales').notNull().default(0),
  demandTrend: text('demand_trend').notNull().default('stable'),
  riskFlags: jsonb('risk_flags').$type<string[]>().notNull().default([]),
  rawAnalysis: jsonb('raw_analysis').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const supplierProducts = pgTable(
  'supplier_products',
  {
    id: serial('id').primaryKey(),
    supplierId: integer('supplier_id')
      .references(() => suppliers.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    supplierSku: text('supplier_sku').notNull(),
    unitCostGbp: numeric('unit_cost_gbp', { precision: 12, scale: 2 }).notNull(),
    moq: integer('moq').notNull().default(10),
    casePackQty: integer('case_pack_qty').notNull().default(1),
    leadTimeDays: integer('lead_time_days').notNull().default(5),
    stockStatus: text('stock_status').notNull().default('in_stock'),
    lastQuotedAt: timestamp('last_quoted_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('supplier_product_uniq_idx').on(table.supplierId, table.productId)]
);

export const supplierQuotations = pgTable('supplier_quotations', {
  id: serial('id').primaryKey(),
  supplierId: integer('supplier_id')
    .references(() => suppliers.id, { onDelete: 'cascade' })
    .notNull(),
  productId: integer('product_id')
    .references(() => products.id, { onDelete: 'cascade' })
    .notNull(),
  quoteRef: text('quote_ref').notNull().unique(),
  unitPriceGbp: numeric('unit_price_gbp', { precision: 12, scale: 2 }).notNull(),
  moq: integer('moq').notNull().default(10),
  shippingCostGbp: numeric('shipping_cost_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  validUntil: timestamp('valid_until'),
  status: text('status').notNull().default('pending'), // pending, accepted, rejected, expired
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// ============================================================================
// 4. WAREHOUSE & INVENTORY MANAGEMENT
// ============================================================================

export const warehouses = pgTable('warehouses', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  providerType: text('provider_type').notNull().default('mock_3pl'), // mock_3pl, custom_api
  apiBaseUrl: text('api_base_url'),
  authType: text('auth_type').notNull().default('bearer_api_key'),
  configJson: jsonb('config_json').$type<Record<string, unknown>>().notNull().default({}),
  encryptedCredentials: text('encrypted_credentials'),
  status: text('status').notNull().default('connected'), // connected, disconnected, error
  lastSyncAt: timestamp('last_sync_at'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const warehouseLocations = pgTable('warehouse_locations', {
  id: serial('id').primaryKey(),
  warehouseId: integer('warehouse_id')
    .references(() => warehouses.id, { onDelete: 'cascade' })
    .notNull(),
  zone: text('zone').notNull(),
  aisle: text('aisle').notNull(),
  binCode: text('bin_code').notNull(),
  capacityUnits: integer('capacity_units').notNull().default(500),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const inventoryRecords = pgTable(
  'inventory_records',
  {
    id: serial('id').primaryKey(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    warehouseId: integer('warehouse_id')
      .references(() => warehouses.id, { onDelete: 'cascade' })
      .notNull(),
    supplierId: integer('supplier_id').references(() => suppliers.id),
    sku: text('sku').notNull(),
    qtyOrdered: integer('qty_ordered').notNull().default(0),
    qtyReceived: integer('qty_received').notNull().default(0),
    qtyInspected: integer('qty_inspected').notNull().default(0),
    qtyAccepted: integer('qty_accepted').notNull().default(0),
    qtyAvailable: integer('qty_available').notNull().default(0),
    qtyReserved: integer('qty_reserved').notNull().default(0),
    qtyDispatched: integer('qty_dispatched').notNull().default(0),
    qtyReturned: integer('qty_returned').notNull().default(0),
    qtyDamaged: integer('qty_damaged').notNull().default(0),
    reorderThreshold: integer('reorder_threshold').notNull().default(15),
    unitValueGbp: numeric('unit_value_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
    lastReconciledAt: timestamp('last_reconciled_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('inventory_product_warehouse_idx').on(table.productId, table.warehouseId)]
);

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: serial('id').primaryKey(),
    inventoryId: integer('inventory_id')
      .references(() => inventoryRecords.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    warehouseId: integer('warehouse_id')
      .references(() => warehouses.id)
      .notNull(),
    movementType: text('movement_type').notNull(), // receipt, reservation, release, dispatch, return_restock, return_damaged, adjustment, dispute_writeoff
    quantityDelta: integer('quantity_delta').notNull(),
    previousAvailable: integer('previous_available').notNull(),
    newAvailable: integer('new_available').notNull(),
    referenceType: text('reference_type'),
    referenceId: text('reference_id'),
    reason: text('reason').notNull(),
    performedBy: text('performed_by').notNull().default('system'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('stock_movements_inv_idx').on(table.inventoryId)]
);

export const warehouseSyncLogs = pgTable('warehouse_sync_logs', {
  id: serial('id').primaryKey(),
  warehouseId: integer('warehouse_id')
    .references(() => warehouses.id, { onDelete: 'cascade' })
    .notNull(),
  operation: text('operation').notNull(),
  direction: text('direction').notNull().default('outbound'), // outbound, inbound
  status: text('status').notNull(), // success, failed, retrying
  requestPayload: jsonb('request_payload').$type<Record<string, unknown>>().default({}),
  responsePayload: jsonb('response_payload').$type<Record<string, unknown>>().default({}),
  errorMessage: text('error_message'),
  retryCount: integer('retry_count').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// ============================================================================
// 5. PURCHASING & INBOUND DELIVERIES
// ============================================================================

export const purchaseOrders = pgTable('purchase_orders', {
  id: serial('id').primaryKey(),
  poNumber: text('po_number').notNull().unique(),
  supplierId: integer('supplier_id')
    .references(() => suppliers.id)
    .notNull(),
  warehouseId: integer('warehouse_id')
    .references(() => warehouses.id)
    .notNull(),
  status: text('status').notNull().default('pending_approval'), // draft, pending_approval, approved, sent, partially_received, received, discrepancy, cancelled
  subtotalGbp: numeric('subtotal_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  shippingCostGbp: numeric('shipping_cost_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  taxGbp: numeric('tax_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  totalGbp: numeric('total_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  expectedDeliveryDate: timestamp('expected_delivery_date'),
  trackingNumber: text('tracking_number'),
  supplierInvoiceRef: text('supplier_invoice_ref'),
  paymentStatus: text('payment_status').notNull().default('unpaid'), // unpaid, pending_approval, approved, paid
  approvedBy: integer('approved_by').references(() => users.id),
  approvedAt: timestamp('approved_at'),
  sentAt: timestamp('sent_at'),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const purchaseOrderItems = pgTable('purchase_order_items', {
  id: serial('id').primaryKey(),
  purchaseOrderId: integer('purchase_order_id')
    .references(() => purchaseOrders.id, { onDelete: 'cascade' })
    .notNull(),
  productId: integer('product_id')
    .references(() => products.id)
    .notNull(),
  supplierSku: text('supplier_sku').notNull(),
  quantityOrdered: integer('quantity_ordered').notNull(),
  quantityReceived: integer('quantity_received').notNull().default(0),
  unitCostGbp: numeric('unit_cost_gbp', { precision: 12, scale: 2 }).notNull(),
  lineTotalGbp: numeric('line_total_gbp', { precision: 12, scale: 2 }).notNull(),
  notes: text('notes'),
});

export const stockReceipts = pgTable('stock_receipts', {
  id: serial('id').primaryKey(),
  purchaseOrderId: integer('purchase_order_id')
    .references(() => purchaseOrders.id)
    .notNull(),
  warehouseId: integer('warehouse_id')
    .references(() => warehouses.id)
    .notNull(),
  receiptRef: text('receipt_ref').notNull().unique(),
  status: text('status').notNull().default('received'), // expected, partial, received, discrepancy, rejected
  receivedBy: text('received_by').notNull().default('Warehouse Receiving Team'),
  notes: text('notes'),
  receivedAt: timestamp('received_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const stockInspections = pgTable('stock_inspections', {
  id: serial('id').primaryKey(),
  stockReceiptId: integer('stock_receipt_id')
    .references(() => stockReceipts.id, { onDelete: 'cascade' })
    .notNull(),
  productId: integer('product_id')
    .references(() => products.id)
    .notNull(),
  expectedQty: integer('expected_qty').notNull(),
  receivedQty: integer('received_qty').notNull(),
  acceptedQty: integer('accepted_qty').notNull(),
  damagedQty: integer('damaged_qty').notNull().default(0),
  missingQty: integer('missing_qty').notNull().default(0),
  rejectedQty: integer('rejected_qty').notNull().default(0),
  inspectionStatus: text('inspection_status').notNull().default('passed'), // pending, passed, discrepancy, failed
  disputeStatus: text('dispute_status'), // none, raised, resolved
  notes: text('notes'),
  inspectedAt: timestamp('inspected_at').defaultNow().notNull(),
});

// ============================================================================
// 6. MARKETPLACE (eBay UK)
// ============================================================================

export const marketplaceAccounts = pgTable('marketplace_accounts', {
  id: serial('id').primaryKey(),
  marketplace: text('marketplace').notNull().default('ebay_uk'),
  environment: text('environment').notNull().default('sandbox'), // sandbox, production
  accountName: text('account_name').notNull(),
  sellerUsername: text('seller_username'),
  clientId: text('client_id'),
  encryptedAccessToken: text('encrypted_access_token'),
  encryptedRefreshToken: text('encrypted_refresh_token'),
  tokenExpiresAt: timestamp('token_expires_at'),
  scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
  connectionStatus: text('connection_status').notNull().default('disconnected'), // disconnected, connected, token_expired, error
  lastSyncAt: timestamp('last_sync_at'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const ebayListings = pgTable(
  'ebay_listings',
  {
    id: serial('id').primaryKey(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    marketplaceAccountId: integer('marketplace_account_id')
      .references(() => marketplaceAccounts.id)
      .notNull(),
    sku: text('sku').notNull(),
    ebayItemId: text('ebay_item_id'),
    offerId: text('offer_id'),
    listingTitle: text('listing_title').notNull(),
    listingDescription: text('listing_description').notNull(),
    categoryId: text('category_id'),
    itemSpecifics: jsonb('item_specifics').$type<Record<string, string>>().notNull().default({}),
    listingPriceGbp: numeric('listing_price_gbp', { precision: 12, scale: 2 }).notNull(),
    quantityListed: integer('quantity_listed').notNull().default(0),
    status: text('status').notNull().default('draft'), // draft, pending_approval, approved, published, paused, ended, error
    lastSyncedAt: timestamp('last_synced_at'),
    syncError: text('sync_error'),
    viewsCount: integer('views_count').notNull().default(0),
    watchersCount: integer('watchers_count').notNull().default(0),
    soldCount: integer('sold_count').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('ebay_listing_account_sku_idx').on(table.marketplaceAccountId, table.sku)]
);

export const marketplaceSyncLogs = pgTable('marketplace_sync_logs', {
  id: serial('id').primaryKey(),
  marketplaceAccountId: integer('marketplace_account_id')
    .references(() => marketplaceAccounts.id, { onDelete: 'cascade' })
    .notNull(),
  syncType: text('sync_type').notNull(),
  status: text('status').notNull(),
  itemsProcessed: integer('items_processed').notNull().default(0),
  details: jsonb('details').$type<Record<string, unknown>>().default({}),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// ============================================================================
// 7. CUSTOMER ORDERS & FULFILMENT
// ============================================================================

export const customerOrders = pgTable(
  'customer_orders',
  {
    id: serial('id').primaryKey(),
    externalOrderId: text('external_order_id').notNull().unique(),
    marketplaceAccountId: integer('marketplace_account_id').references(() => marketplaceAccounts.id),
    marketplace: text('marketplace').notNull().default('ebay_uk'),
    buyerUsername: text('buyer_username').notNull(),
    buyerPostcode: text('buyer_postcode').notNull(),
    shippingAddressMasked: jsonb('shipping_address_masked')
      .$type<{ city: string; postcodePrefix: string; country: string }>()
      .notNull(),
    orderTotalGbp: numeric('order_total_gbp', { precision: 12, scale: 2 }).notNull(),
    marketplaceFeeGbp: numeric('marketplace_fee_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
    shippingPaidGbp: numeric('shipping_paid_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
    fulfilmentCostGbp: numeric('fulfilment_cost_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
    netOrderProfitGbp: numeric('net_order_profit_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
    paymentStatus: text('payment_status').notNull().default('paid'), // paid, pending, refunded
    fulfilmentStatus: text('fulfilment_status').notNull().default('new'), // new, validated, stock_unavailable, reserved, sent_to_warehouse, picking, packing, dispatched, delivered, cancelled
    warehouseDispatchRef: text('warehouse_dispatch_ref'),
    trackingNumber: text('tracking_number'),
    carrier: text('carrier'),
    dispatchedAt: timestamp('dispatched_at'),
    trackingSyncedToEbayAt: timestamp('tracking_synced_to_ebay_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('customer_orders_status_idx').on(table.fulfilmentStatus)]
);

export const orderItems = pgTable('order_items', {
  id: serial('id').primaryKey(),
  orderId: integer('order_id')
    .references(() => customerOrders.id, { onDelete: 'cascade' })
    .notNull(),
  productId: integer('product_id')
    .references(() => products.id)
    .notNull(),
  listingId: integer('listing_id').references(() => ebayListings.id),
  sku: text('sku').notNull(),
  title: text('title').notNull(),
  quantity: integer('quantity').notNull(),
  unitPriceGbp: numeric('unit_price_gbp', { precision: 12, scale: 2 }).notNull(),
  lineTotalGbp: numeric('line_total_gbp', { precision: 12, scale: 2 }).notNull(),
  unitCostGbp: numeric('unit_cost_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
});

export const orderStatusHistory = pgTable('order_status_history', {
  id: serial('id').primaryKey(),
  orderId: integer('order_id')
    .references(() => customerOrders.id, { onDelete: 'cascade' })
    .notNull(),
  fromStatus: text('from_status'),
  toStatus: text('to_status').notNull(),
  note: text('note'),
  actor: text('actor').notNull().default('system'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const fulfilmentRequests = pgTable('fulfilment_requests', {
  id: serial('id').primaryKey(),
  orderId: integer('order_id')
    .references(() => customerOrders.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  warehouseId: integer('warehouse_id')
    .references(() => warehouses.id)
    .notNull(),
  warehouseRequestId: text('warehouse_request_id').notNull(),
  status: text('status').notNull().default('queued'), // queued, acknowledged, picking, packing, dispatched, failed
  pickingConfirmedAt: timestamp('picking_confirmed_at'),
  packingConfirmedAt: timestamp('packing_confirmed_at'),
  dispatchedAt: timestamp('dispatched_at'),
  shippingCostGbp: numeric('shipping_cost_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  errorMessage: text('error_message'),
  retryCount: integer('retry_count').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// ============================================================================
// 8. RETURNS & REFUNDS
// ============================================================================

export const returnRequests = pgTable('return_requests', {
  id: serial('id').primaryKey(),
  returnRef: text('return_ref').notNull().unique(),
  orderId: integer('order_id')
    .references(() => customerOrders.id)
    .notNull(),
  marketplaceReturnId: text('marketplace_return_id'),
  reason: text('reason').notNull(),
  customerComment: text('customer_comment'),
  status: text('status').notNull().default('requested'), // requested, authorised, in_transit, received, inspection_pending, inspection_completed, photos_received, resalable, damaged, incomplete, supplier_claim_required, refund_recommended, refund_approved, refund_completed, inventory_updated, rejected
  inspectionNotes: text('inspection_notes'),
  conditionGrade: text('condition_grade'), // resalable, damaged_minor, damaged_unsellable, incomplete
  photoUrls: jsonb('photo_urls').$type<string[]>().notNull().default([]),
  recommendedRefundGbp: numeric('recommended_refund_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
  approvedRefundGbp: numeric('approved_refund_gbp', { precision: 12, scale: 2 }),
  aiRecommendation: text('ai_recommendation'),
  requiresApproval: boolean('requires_approval').notNull().default(true),
  approvedBy: integer('approved_by').references(() => users.id),
  refundedAt: timestamp('refunded_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// ============================================================================
// 9. FINANCIAL MANAGEMENT
// ============================================================================

export const financialTransactions = pgTable(
  'financial_transactions',
  {
    id: serial('id').primaryKey(),
    transactionRef: text('transaction_ref').notNull().unique(),
    type: text('type').notNull(), // sale_revenue, product_cogs, supplier_payment, marketplace_fee, warehouse_fee, shipping_expense, refund, operating_expense
    direction: text('direction').notNull(), // inflow, outflow
    amountGbp: numeric('amount_gbp', { precision: 12, scale: 2 }).notNull(),
    currency: text('currency').notNull().default('GBP'),
    referenceType: text('reference_type'),
    referenceId: text('reference_id'),
    description: text('description').notNull(),
    reconciled: boolean('reconciled').notNull().default(false),
    reconciledAt: timestamp('reconciled_at'),
    transactionDate: timestamp('transaction_date').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('financial_tx_type_date_idx').on(table.type, table.transactionDate)]
);

// ============================================================================
// 10. AI AGENTS, APPROVALS, AUTOMATION & NOTIFICATIONS
// ============================================================================

export const aiAgents = pgTable('ai_agents', {
  id: serial('id').primaryKey(),
  agentKey: text('agent_key').notNull().unique(),
  name: text('name').notNull(),
  roleDescription: text('role_description').notNull(),
  status: text('status').notNull().default('idle'), // idle, running, error, disabled
  autonomousActionsCount: integer('autonomous_actions_count').notNull().default(0),
  lastRunAt: timestamp('last_run_at'),
  lastSummary: text('last_summary'),
  configJson: jsonb('config_json').$type<Record<string, unknown>>().notNull().default({}),
});

export const aiExecutions = pgTable('ai_executions', {
  id: serial('id').primaryKey(),
  agentId: integer('agent_id')
    .references(() => aiAgents.id, { onDelete: 'cascade' })
    .notNull(),
  agentKey: text('agent_key').notNull(),
  triggerType: text('trigger_type').notNull().default('manual'), // manual, scheduled, event
  status: text('status').notNull().default('running'), // running, completed, failed
  inputSummary: jsonb('input_summary').$type<Record<string, unknown>>().default({}),
  outputSummary: jsonb('output_summary').$type<Record<string, unknown>>().default({}),
  modelUsed: text('model_used').notNull().default('gemini-4-hydrogen'),
  durationMs: integer('duration_ms'),
  errorMessage: text('error_message'),
  startedAt: timestamp('started_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
});

export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: serial('id').primaryKey(),
    actionType: text('action_type').notNull(), // purchase_order, supplier_payment, ebay_listing_publish, ebay_listing_update, price_override, exceptional_refund, dispute_settlement, unusual_transaction
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    title: text('title').notNull(),
    requestedByAgent: text('requested_by_agent').notNull(),
    aiRecommendation: text('ai_recommendation').notNull(),
    financialImpactGbp: numeric('financial_impact_gbp', { precision: 12, scale: 2 }).notNull().default('0.00'),
    supportingEvidence: jsonb('supporting_evidence').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('pending'), // pending, approved, rejected, executed, failed
    decisionNotes: text('decision_notes'),
    decidedBy: integer('decided_by').references(() => users.id),
    decidedAt: timestamp('decided_at'),
    executionResult: jsonb('execution_result').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('approval_requests_status_idx').on(table.status)]
);

export const automationJobs = pgTable('automation_jobs', {
  id: serial('id').primaryKey(),
  jobKey: text('job_key').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  cronSchedule: text('cron_schedule').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  lastRunAt: timestamp('last_run_at'),
  nextRunAt: timestamp('next_run_at'),
  lastStatus: text('last_status').notNull().default('idle'), // idle, running, success, failed
  retryCount: integer('retry_count').notNull().default(0),
  maxRetries: integer('max_retries').notNull().default(3),
  lastError: text('last_error'),
  configJson: jsonb('config_json').$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id),
    category: text('category').notNull(),
    severity: text('severity').notNull().default('info'), // info, warning, critical, success
    title: text('title').notNull(),
    message: text('message').notNull(),
    actionUrl: text('action_url'),
    isRead: boolean('is_read').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('notifications_read_idx').on(table.isRead, table.createdAt)]
);

// ============================================================================
// RELATIONS
// ============================================================================

export const usersRelations = relations(users, ({ one }) => ({
  role: one(roles, { fields: [users.roleId], references: [roles.id] }),
  profile: one(userProfiles, { fields: [users.id], references: [userProfiles.userId] }),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(productCategories, { fields: [products.categoryId], references: [productCategories.id] }),
  cost: one(productCosts, { fields: [products.id], references: [productCosts.productId] }),
  researchRecords: many(productResearchRecords),
  supplierProducts: many(supplierProducts),
}));

export const purchaseOrdersRelations = relations(purchaseOrders, ({ one, many }) => ({
  supplier: one(suppliers, { fields: [purchaseOrders.supplierId], references: [suppliers.id] }),
  warehouse: one(warehouses, { fields: [purchaseOrders.warehouseId], references: [warehouses.id] }),
  items: many(purchaseOrderItems),
}));

export const customerOrdersRelations = relations(customerOrders, ({ many, one }) => ({
  items: many(orderItems),
  statusHistory: many(orderStatusHistory),
  fulfilmentRequest: one(fulfilmentRequests, {
    fields: [customerOrders.id],
    references: [fulfilmentRequests.orderId],
  }),
}));
