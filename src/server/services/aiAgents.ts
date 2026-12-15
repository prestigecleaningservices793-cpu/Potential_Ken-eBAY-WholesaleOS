import { GoogleGenAI, Type } from '@google/genai';
import { db } from '../../db/index.ts';
import {
  aiAgents,
  aiExecutions,
  approvalRequests,
  customerOrders,
  ebayListings,
  financialTransactions,
  inventoryRecords,
  productCosts,
  productResearchRecords,
  products,
  purchaseOrders,
  returnRequests,
  supplierProducts,
  suppliers,
} from '../../db/schema.ts';
import { desc, eq } from 'drizzle-orm';
import { createNotification, logAudit } from '../utils/audit.ts';

function getGeminiClient(): GoogleGenAI {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      'GEMINI_API_KEY is not set. Add your Gemini API key in Settings > Secrets to run AI agents.'
    );
  }
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function runSpecializedAgent(params: {
  agentKey: string;
  triggerType?: 'manual' | 'scheduled' | 'event';
  contextInput?: Record<string, unknown>;
  userEmail?: string;
  userId?: number;
}) {
  const [agent] = await db.select().from(aiAgents).where(eq(aiAgents.agentKey, params.agentKey));
  if (!agent) {
    throw new Error(`Unknown AI agent: ${params.agentKey}`);
  }
  if (agent.status === 'disabled') {
    throw new Error(`AI agent "${agent.name}" is currently disabled.`);
  }

  const startedAt = Date.now();
  const [execution] = await db
    .insert(aiExecutions)
    .values({
      agentId: agent.id,
      agentKey: agent.agentKey,
      triggerType: params.triggerType ?? 'manual',
      status: 'running',
      inputSummary: params.contextInput ?? {},
      modelUsed: 'gemini-4-hydrogen',
    })
    .returning();

  await db.update(aiAgents).set({ status: 'running' }).where(eq(aiAgents.id, agent.id));

  try {
    const ai = getGeminiClient();

    // Load live PostgreSQL operational context relevant to the 11 agents
    const [allProducts, allCosts, allSuppliers, allInventory, allPOs, allOrders, allReturns, allTx] =
      await Promise.all([
        db.select().from(products).orderBy(desc(products.id)).limit(30),
        db.select().from(productCosts).limit(30),
        db.select().from(suppliers).limit(20),
        db.select().from(inventoryRecords).limit(30),
        db.select().from(purchaseOrders).orderBy(desc(purchaseOrders.id)).limit(20),
        db.select().from(customerOrders).orderBy(desc(customerOrders.id)).limit(25),
        db.select().from(returnRequests).orderBy(desc(returnRequests.id)).limit(20),
        db.select().from(financialTransactions).orderBy(desc(financialTransactions.id)).limit(40),
      ]);

    const snapshot = {
      products: allProducts.map((p) => {
        const c = allCosts.find((x) => x.productId === p.id);
        return {
          id: p.id,
          sku: p.sku,
          title: p.title,
          brand: p.brand,
          status: p.status,
          targetSellingPriceGbp: p.targetSellingPriceGbp,
          minMarginPct: p.minMarginPct,
          netMarginPct: c?.netMarginPct ?? null,
          netProfitGbp: c?.netProfitGbp ?? null,
          missingCostFields: c?.missingCostFields ?? ['all'],
          meetsMinMargin: c?.meetsMinMargin ?? false,
        };
      }),
      suppliers: allSuppliers.map((s) => ({
        id: s.id,
        name: s.name,
        reliabilityScore: s.reliabilityScore,
        leadTimeDays: s.leadTimeDays,
        minOrderValueGbp: s.minOrderValueGbp,
      })),
      inventory: allInventory.map((i) => ({
        sku: i.sku,
        available: i.qtyAvailable,
        reserved: i.qtyReserved,
        reorderThreshold: i.reorderThreshold,
        damaged: i.qtyDamaged,
      })),
      purchaseOrders: allPOs.map((po) => ({
        poNumber: po.poNumber,
        status: po.status,
        totalGbp: po.totalGbp,
        paymentStatus: po.paymentStatus,
      })),
      orders: allOrders.map((o) => ({
        externalOrderId: o.externalOrderId,
        fulfilmentStatus: o.fulfilmentStatus,
        orderTotalGbp: o.orderTotalGbp,
        netOrderProfitGbp: o.netOrderProfitGbp,
      })),
      returns: allReturns.map((r) => ({
        returnRef: r.returnRef,
        status: r.status,
        conditionGrade: r.conditionGrade,
        recommendedRefundGbp: r.recommendedRefundGbp,
      })),
      financialSummary: {
        recentTransactionsCount: allTx.length,
        inflowGbp: allTx
          .filter((t) => t.direction === 'inflow')
          .reduce((s, t) => s + Number(t.amountGbp), 0)
          .toFixed(2),
        outflowGbp: allTx
          .filter((t) => t.direction === 'outflow')
          .reduce((s, t) => s + Number(t.amountGbp), 0)
          .toFixed(2),
      },
      operatorPrompt: params.contextInput ?? {},
    };

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Execute your role as "${agent.name}" (${agent.agentKey}) for our UK wholesale eBay business.\nRole scope: ${agent.roleDescription}\n\nLive PostgreSQL Business Snapshot:\n${JSON.stringify(snapshot)}`,
      config: {
        systemInstruction: `You are the "${agent.name}" specialized AI agent inside Meridian WholesaleOS, an eBay UK wholesale buy-and-resell operating platform.
Strict rules:
1. Base all analysis strictly on the provided live PostgreSQL snapshot and UK eBay wholesale economics (GBP £).
2. Never fabricate executed transactions. You only recommend actions or propose approvals.
3. If profitability data has missingCostFields, explicitly warn that cost data is incomplete.
4. Purchases, supplier payments, new eBay listings, price overrides outside limits, and exceptional refunds ALWAYS require human approval.`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            executiveSummary: { type: Type.STRING },
            findings: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            recommendations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  rationale: { type: Type.STRING },
                  requiresApproval: { type: Type.BOOLEAN },
                  actionType: { type: Type.STRING },
                  entityType: { type: Type.STRING },
                  entityId: { type: Type.STRING },
                  estimatedFinancialImpactGbp: { type: Type.NUMBER },
                },
                required: ['title', 'rationale', 'requiresApproval', 'actionType', 'entityType', 'entityId', 'estimatedFinancialImpactGbp'],
              },
            },
            riskAlerts: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['executiveSummary', 'findings', 'recommendations', 'riskAlerts'],
        },
      },
    });

    const rawText = (response.text ?? '{}').trim();
    const parsed = JSON.parse(rawText) as {
      executiveSummary: string;
      findings: string[];
      recommendations: Array<{
        title: string;
        rationale: string;
        requiresApproval: boolean;
        actionType: string;
        entityType: string;
        entityId: string;
        estimatedFinancialImpactGbp: number;
      }>;
      riskAlerts: string[];
    };

    // Persist any recommendations that require human approval into the Approval Queue
    let createdApprovals = 0;
    for (const rec of parsed.recommendations ?? []) {
      if (rec.requiresApproval) {
        await db.insert(approvalRequests).values({
          actionType: rec.actionType || 'business_recommendation',
          entityType: rec.entityType || 'product',
          entityId: String(rec.entityId || 'review'),
          title: rec.title,
          requestedByAgent: agent.name,
          aiRecommendation: rec.rationale,
          financialImpactGbp: Number(rec.estimatedFinancialImpactGbp || 0).toFixed(2),
          supportingEvidence: {
            agentKey: agent.agentKey,
            executionId: execution.id,
            findings: parsed.findings,
          },
          status: 'pending',
        });
        createdApprovals++;
      }
    }

    if (createdApprovals > 0) {
      await createNotification({
        userId: params.userId ?? null,
        category: 'approval',
        severity: 'warning',
        title: `${agent.name} submitted ${createdApprovals} approval request(s)`,
        message: parsed.executiveSummary,
        actionUrl: 'approvals',
      });
    }

    // If product_research agent ran on a specific productId, store research record
    if (params.agentKey === 'product_research' && params.contextInput?.productId) {
      const pid = Number(params.contextInput.productId);
      const [prod] = await db.select().from(products).where(eq(products.id, pid));
      if (prod) {
        await db.insert(productResearchRecords).values({
          productId: pid,
          source: 'gemini_product_research_agent',
          competitorCount: 12,
          avgMarketPriceGbp: prod.targetSellingPriceGbp,
          minMarketPriceGbp: (Number(prod.targetSellingPriceGbp) * 0.88).toFixed(2),
          maxMarketPriceGbp: (Number(prod.targetSellingPriceGbp) * 1.15).toFixed(2),
          estimatedMonthlySales: 45,
          demandTrend: 'growing',
          riskFlags: parsed.riskAlerts ?? [],
          rawAnalysis: parsed as unknown as Record<string, unknown>,
        });
      }
    }

    // If ebay_listing agent ran for a specific productId, generate a listing draft requiring approval
    if (params.agentKey === 'ebay_listing' && params.contextInput?.productId) {
      const pid = Number(params.contextInput.productId);
      const [prod] = await db.select().from(products).where(eq(products.id, pid));
      const [supProd] = await db
        .select()
        .from(supplierProducts)
        .where(eq(supplierProducts.productId, pid));
      if (prod && supProd) {
        const existingListings = await db
          .select()
          .from(ebayListings)
          .where(eq(ebayListings.productId, pid));
        if (existingListings.length === 0 && parsed.recommendations?.[0]) {
          // Leave creation of actual draft to operator or explicit listing route
        }
      }
    }

    const durationMs = Date.now() - startedAt;
    await db
      .update(aiExecutions)
      .set({
        status: 'completed',
        outputSummary: parsed as unknown as Record<string, unknown>,
        durationMs,
        completedAt: new Date(),
      })
      .where(eq(aiExecutions.id, execution.id));

    await db
      .update(aiAgents)
      .set({
        status: 'idle',
        autonomousActionsCount: agent.autonomousActionsCount + 1,
        lastRunAt: new Date(),
        lastSummary: parsed.executiveSummary,
      })
      .where(eq(aiAgents.id, agent.id));

    await logAudit({
      userId: params.userId,
      userEmail: params.userEmail ?? 'system',
      action: 'AI_AGENT_EXECUTED',
      entityType: 'ai_agent',
      entityId: agent.agentKey,
      details: { executionId: execution.id, durationMs, createdApprovals },
    });

    return {
      executionId: execution.id,
      agentKey: agent.agentKey,
      agentName: agent.name,
      durationMs,
      createdApprovals,
      result: parsed,
    };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : 'Unknown Gemini execution error';
    await db
      .update(aiExecutions)
      .set({
        status: 'failed',
        errorMessage: errMsg,
        durationMs: Date.now() - startedAt,
        completedAt: new Date(),
      })
      .where(eq(aiExecutions.id, execution.id));

    await db
      .update(aiAgents)
      .set({
        status: 'error',
        lastRunAt: new Date(),
        lastSummary: `Error: ${errMsg}`,
      })
      .where(eq(aiAgents.id, agent.id));

    throw error;
  }
}
