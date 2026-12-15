export interface CostInput {
  targetSellingPriceGbp: number;
  minMarginPct: number;
  wholesaleCostGbp?: number | null;
  inboundDeliveryGbp?: number | null;
  ebayFeePct?: number | null;
  paymentFeePct?: number | null;
  fixedOrderFeeGbp?: number | null;
  warehouseReceivingGbp?: number | null;
  storageFeeMonthlyGbp?: number | null;
  pickPackFeeGbp?: number | null;
  outboundShippingGbp?: number | null;
  returnsAllowancePct?: number | null;
  otherOperatingGbp?: number | null;
}

export interface ProfitabilityBreakdown {
  missingCostFields: string[];
  hasCompleteCostData: boolean;
  sellingPriceGbp: number;
  totalLandedCostGbp: number;
  ebayFeeGbp: number;
  paymentFeeGbp: number;
  fulfilmentAndShippingGbp: number;
  returnsAllowanceGbp: number;
  otherOperatingGbp: number;
  grossProfitGbp: number;
  netProfitGbp: number;
  grossMarginPct: number;
  netMarginPct: number;
  breakEvenPriceGbp: number;
  roiPct: number;
  meetsMinMargin: boolean;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function calculateProfitability(input: CostInput): ProfitabilityBreakdown {
  const missingCostFields: string[] = [];

  if (input.wholesaleCostGbp == null) missingCostFields.push('wholesaleCostGbp');
  if (input.inboundDeliveryGbp == null) missingCostFields.push('inboundDeliveryGbp');
  if (input.warehouseReceivingGbp == null) missingCostFields.push('warehouseReceivingGbp');
  if (input.storageFeeMonthlyGbp == null) missingCostFields.push('storageFeeMonthlyGbp');
  if (input.pickPackFeeGbp == null) missingCostFields.push('pickPackFeeGbp');
  if (input.outboundShippingGbp == null) missingCostFields.push('outboundShippingGbp');

  const sellingPrice = Math.max(0, Number(input.targetSellingPriceGbp || 0));
  const wholesale = Math.max(0, Number(input.wholesaleCostGbp ?? 0));
  const inbound = Math.max(0, Number(input.inboundDeliveryGbp ?? 0));
  const receiving = Math.max(0, Number(input.warehouseReceivingGbp ?? 0));
  const storage = Math.max(0, Number(input.storageFeeMonthlyGbp ?? 0));
  const pickPack = Math.max(0, Number(input.pickPackFeeGbp ?? 0));
  const outbound = Math.max(0, Number(input.outboundShippingGbp ?? 0));
  const otherOp = Math.max(0, Number(input.otherOperatingGbp ?? 0));

  const ebayFeePct = Math.max(0, Number(input.ebayFeePct ?? 12.9));
  const paymentFeePct = Math.max(0, Number(input.paymentFeePct ?? 0));
  const fixedOrderFee = Math.max(0, Number(input.fixedOrderFeeGbp ?? 0.3));
  const returnsPct = Math.max(0, Number(input.returnsAllowancePct ?? 3.0));

  const totalLandedCostGbp = round2(wholesale + inbound + receiving);
  const ebayFeeGbp = round2(sellingPrice * (ebayFeePct / 100) + fixedOrderFee);
  const paymentFeeGbp = round2(sellingPrice * (paymentFeePct / 100));
  const fulfilmentAndShippingGbp = round2(storage + pickPack + outbound);
  const returnsAllowanceGbp = round2(sellingPrice * (returnsPct / 100));

  const grossProfitGbp = round2(sellingPrice - totalLandedCostGbp);
  const totalNonLandedCosts = round2(
    ebayFeeGbp + paymentFeeGbp + fulfilmentAndShippingGbp + returnsAllowanceGbp + otherOp
  );
  const netProfitGbp = round2(grossProfitGbp - totalNonLandedCosts);

  const grossMarginPct = sellingPrice > 0 ? round2((grossProfitGbp / sellingPrice) * 100) : 0;
  const netMarginPct = sellingPrice > 0 ? round2((netProfitGbp / sellingPrice) * 100) : 0;
  const roiPct = totalLandedCostGbp > 0 ? round2((netProfitGbp / totalLandedCostGbp) * 100) : 0;

  // Break-even: P - P*(ebayFeePct + paymentFeePct + returnsPct)/100 = landed + fixedFee + fulfilment + otherOp
  const variableFeeRate = (ebayFeePct + paymentFeePct + returnsPct) / 100;
  const fixedCosts = totalLandedCostGbp + fixedOrderFee + fulfilmentAndShippingGbp + otherOp;
  const breakEvenPriceGbp =
    variableFeeRate < 0.99 ? round2(fixedCosts / (1 - variableFeeRate)) : round2(fixedCosts);

  const hasCompleteCostData = missingCostFields.length === 0;
  const meetsMinMargin = hasCompleteCostData && netMarginPct >= Number(input.minMarginPct ?? 18);

  return {
    missingCostFields,
    hasCompleteCostData,
    sellingPriceGbp: round2(sellingPrice),
    totalLandedCostGbp,
    ebayFeeGbp,
    paymentFeeGbp,
    fulfilmentAndShippingGbp,
    returnsAllowanceGbp,
    otherOperatingGbp: round2(otherOp),
    grossProfitGbp,
    netProfitGbp,
    grossMarginPct,
    netMarginPct,
    breakEvenPriceGbp,
    roiPct,
    meetsMinMargin,
  };
}
