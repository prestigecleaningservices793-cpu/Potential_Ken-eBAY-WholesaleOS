import React, { useEffect, useState } from 'react';
import { Plus, Bot, PackageCheck } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import { StatusText, formatGbp } from './StatusText';

interface Supplier {
  id: number;
  name: string;
  code: string;
  status: string;
  country: string;
  paymentTerms: string;
  leadTimeDays: number;
  minOrderValueGbp: string;
  reliabilityScore: string;
  onTimeDeliveryRate: string;
  defectRate: string;
  catalogueCount: number;
  quotations: Array<{
    id: number;
    quoteRef: string;
    productTitle?: string;
    unitPriceGbp: string;
    moq: number;
    status: string;
  }>;
}

interface PurchaseOrder {
  id: number;
  poNumber: string;
  supplierName: string;
  warehouseName: string;
  status: string;
  totalGbp: string;
  paymentStatus: string;
  trackingNumber: string | null;
  items: Array<{
    id: number;
    productId: number;
    productTitle?: string;
    quantityOrdered: number;
    quantityReceived: number;
    unitCostGbp: string;
    lineTotalGbp: string;
  }>;
}

interface ProductOption {
  id: number;
  sku: string;
  title: string;
  cost: { wholesaleCostGbp: string | null } | null;
}

interface WarehouseOption {
  id: number;
  name: string;
}

export function SuppliersPurchasingSection({
  onRefreshOverview,
}: {
  onRefreshOverview: () => Promise<void>;
}) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [pos, setPos] = useState<PurchaseOrder[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [showSupplierForm, setShowSupplierForm] = useState(false);
  const [showPoForm, setShowPoForm] = useState(false);
  const [receivingPo, setReceivingPo] = useState<PurchaseOrder | null>(null);
  const [agentNote, setAgentNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [supForm, setSupForm] = useState({
    name: '',
    code: '',
    paymentTerms: 'Net 30',
    leadTimeDays: '4',
    minOrderValueGbp: '250',
    contactName: '',
    contactEmail: '',
  });

  const [poForm, setPoForm] = useState({
    supplierId: '',
    warehouseId: '',
    productId: '',
    quantityOrdered: '24',
    unitCostGbp: '19.50',
    shippingCostGbp: '25.00',
  });

  const [receiveForm, setReceiveForm] = useState({
    receivedQty: '24',
    acceptedQty: '24',
    damagedQty: '0',
    rejectedQty: '0',
    notes: 'Delivered directly to fulfilment warehouse bay.',
  });

  const loadAll = async () => {
    try {
      const [supRes, poRes, prodRes, whRes] = await Promise.all([
        apiFetch<{ suppliers: Supplier[] }>('/api/suppliers'),
        apiFetch<{ purchaseOrders: PurchaseOrder[] }>('/api/purchase-orders'),
        apiFetch<{ products: ProductOption[] }>('/api/products'),
        apiFetch<{ warehouses: WarehouseOption[] }>('/api/warehouses'),
      ]);
      setSuppliers(supRes.suppliers);
      setPos(poRes.purchaseOrders);
      setProducts(prodRes.products);
      setWarehouses(whRes.warehouses);
      if (!poForm.supplierId && supRes.suppliers[0]) {
        setPoForm((prev) => ({
          ...prev,
          supplierId: String(supRes.suppliers[0].id),
          warehouseId: whRes.warehouses[0] ? String(whRes.warehouses[0].id) : '',
          productId: prodRes.products[0] ? String(prodRes.products[0].id) : '',
        }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load purchasing data');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleCreateSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/suppliers', {
        method: 'POST',
        body: JSON.stringify({
          name: supForm.name,
          code: supForm.code,
          paymentTerms: supForm.paymentTerms,
          leadTimeDays: Number(supForm.leadTimeDays),
          minOrderValueGbp: Number(supForm.minOrderValueGbp),
          contactName: supForm.contactName || undefined,
          contactEmail: supForm.contactEmail || undefined,
        }),
      });
      setShowSupplierForm(false);
      setSupForm({ ...supForm, name: '', code: '', contactName: '', contactEmail: '' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add supplier');
    }
  };

  const handleCreatePO = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          supplierId: Number(poForm.supplierId),
          warehouseId: Number(poForm.warehouseId),
          shippingCostGbp: Number(poForm.shippingCostGbp),
          items: [
            {
              productId: Number(poForm.productId),
              quantityOrdered: Number(poForm.quantityOrdered),
              unitCostGbp: Number(poForm.unitCostGbp),
            },
          ],
        }),
      });
      setShowPoForm(false);
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create PO');
    }
  };

  const handleReceiveDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receivingPo || !receivingPo.items[0]) return;
    setError(null);
    try {
      await apiFetch(`/api/purchase-orders/${receivingPo.id}/receive`, {
        method: 'POST',
        body: JSON.stringify({
          notes: receiveForm.notes,
          inspections: [
            {
              productId: receivingPo.items[0].productId,
              receivedQty: Number(receiveForm.receivedQty),
              acceptedQty: Number(receiveForm.acceptedQty),
              damagedQty: Number(receiveForm.damagedQty),
              rejectedQty: Number(receiveForm.rejectedQty),
              notes: receiveForm.notes,
            },
          ],
        }),
      });
      setReceivingPo(null);
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reconcile warehouse receipt');
    }
  };

  const runAgent = async (agentKey: string) => {
    setError(null);
    try {
      const res = await apiFetch<{ result: { executiveSummary: string } }>(
        `/api/agents/${agentKey}/run`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setAgentNote(res.result.executiveSummary);
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Agent failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 font-display">
            Suppliers &amp; Direct-to-Warehouse Purchasing
          </h2>
          <p className="text-xs text-slate-500">
            All Purchase Orders require operator approval before supplier dispatch. Suppliers deliver directly to your fulfilment warehouse.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => runAgent('supplier_research')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Bot className="w-3.5 h-3.5 text-blue-700" />
            <span>Run Supplier Agent</span>
          </button>
          <button
            onClick={() => setShowSupplierForm(!showSupplierForm)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Supplier</span>
          </button>
          <button
            onClick={() => setShowPoForm(!showPoForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Purchase Order</span>
          </button>
        </div>
      </div>

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>}
      {agentNote && <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900">{agentNote}</div>}

      {showSupplierForm && (
        <form onSubmit={handleCreateSupplier} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Register Wholesale Supplier</h3>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <input required placeholder="Company Name" value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-md" />
            <input required placeholder="Code (e.g. SUP-KENT)" value={supForm.code} onChange={(e) => setSupForm({ ...supForm, code: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            <input placeholder="Payment Terms" value={supForm.paymentTerms} onChange={(e) => setSupForm({ ...supForm, paymentTerms: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-md" />
            <input type="number" placeholder="Lead Time (days)" value={supForm.leadTimeDays} onChange={(e) => setSupForm({ ...supForm, leadTimeDays: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input placeholder="Primary Contact Name" value={supForm.contactName} onChange={(e) => setSupForm({ ...supForm, contactName: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-md" />
            <input type="email" placeholder="Contact Email" value={supForm.contactEmail} onChange={(e) => setSupForm({ ...supForm, contactEmail: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-md" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowSupplierForm(false)} className="px-3 py-2 text-xs text-slate-600 cursor-pointer">Cancel</button>
              <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Save Supplier</button>
            </div>
          </div>
        </form>
      )}

      {showPoForm && (
        <form onSubmit={handleCreatePO} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Draft Purchase Order (Submits to Approval Queue)</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">Supplier</label>
              <select value={poForm.supplierId} onChange={(e) => setPoForm({ ...poForm, supplierId: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white">
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Destination Warehouse</label>
              <select value={poForm.warehouseId} onChange={(e) => setPoForm({ ...poForm, warehouseId: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white">
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Product</label>
              <select value={poForm.productId} onChange={(e) => setPoForm({ ...poForm, productId: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white">
                {products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.title}</option>)}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">Qty Ordered</label>
              <input type="number" min="1" required value={poForm.quantityOrdered} onChange={(e) => setPoForm({ ...poForm, quantityOrdered: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Unit Cost (£)</label>
              <input type="number" step="0.01" required value={poForm.unitCostGbp} onChange={(e) => setPoForm({ ...poForm, unitCostGbp: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Inbound Freight (£)</label>
              <input type="number" step="0.01" required value={poForm.shippingCostGbp} onChange={(e) => setPoForm({ ...poForm, shippingCostGbp: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowPoForm(false)} className="px-3 py-2 text-xs text-slate-600 cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Submit PO for Approval</button>
          </div>
        </form>
      )}

      {receivingPo && (
        <form onSubmit={handleReceiveDelivery} className="bg-white border border-blue-300 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Record Warehouse Receipt &amp; Inspection — {receivingPo.poNumber}
            </h3>
            <span className="text-xs text-slate-500 font-mono">
              Ordered: {receivingPo.items[0]?.quantityOrdered ?? 0} units
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">Received Qty</label>
              <input type="number" min="0" required value={receiveForm.receivedQty} onChange={(e) => setReceiveForm({ ...receiveForm, receivedQty: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Accepted (Good)</label>
              <input type="number" min="0" required value={receiveForm.acceptedQty} onChange={(e) => setReceiveForm({ ...receiveForm, acceptedQty: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Damaged Qty</label>
              <input type="number" min="0" required value={receiveForm.damagedQty} onChange={(e) => setReceiveForm({ ...receiveForm, damagedQty: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Rejected Qty</label>
              <input type="number" min="0" required value={receiveForm.rejectedQty} onChange={(e) => setReceiveForm({ ...receiveForm, rejectedQty: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            </div>
          </div>
          <input value={receiveForm.notes} onChange={(e) => setReceiveForm({ ...receiveForm, notes: e.target.value })} placeholder="Inspection notes" className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setReceivingPo(null)} className="px-3 py-2 text-xs text-slate-600 cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Reconcile Stock into Inventory</button>
          </div>
        </form>
      )}

      {/* Purchase Orders Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Purchase Orders &amp; Inbound Warehouse Deliveries</h3>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2.5 px-4">PO Number</th>
              <th className="py-2.5 px-3">Supplier &rarr; Warehouse</th>
              <th className="py-2.5 px-3">Items</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-3">Payment</th>
              <th className="py-2.5 px-3 text-right">Total (£)</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {pos.map((po) => (
              <tr key={po.id} className="hover:bg-slate-50">
                <td className="py-2.5 px-4 font-mono font-medium text-slate-900">{po.poNumber}</td>
                <td className="py-2.5 px-3">
                  <div className="text-slate-900">{po.supplierName}</div>
                  <div className="text-slate-500">{po.warehouseName}</div>
                </td>
                <td className="py-2.5 px-3 font-mono tabular-nums">
                  {po.items.map((i) => `${i.quantityReceived}/${i.quantityOrdered} units`).join(', ')}
                </td>
                <td className="py-2.5 px-3"><StatusText status={po.status} /></td>
                <td className="py-2.5 px-3"><StatusText status={po.paymentStatus} /></td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">{formatGbp(po.totalGbp)}</td>
                <td className="py-2.5 px-4 text-right">
                  {['approved', 'sent', 'partially_received'].includes(po.status) ? (
                    <button
                      onClick={() => {
                        setReceivingPo(po);
                        const rem = (po.items[0]?.quantityOrdered ?? 0) - (po.items[0]?.quantityReceived ?? 0);
                        setReceiveForm({ ...receiveForm, receivedQty: String(rem), acceptedQty: String(rem) });
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      <PackageCheck className="w-3.5 h-3.5" />
                      <span>Record Warehouse Receipt</span>
                    </button>
                  ) : po.status === 'pending_approval' ? (
                    <span className="text-slate-400">Awaiting approval</span>
                  ) : (
                    <span className="text-slate-500">Reconciled</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Suppliers Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Approved UK &amp; Trade Suppliers</h3>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2.5 px-4">Supplier</th>
              <th className="py-2.5 px-3">Terms &amp; Lead Time</th>
              <th className="py-2.5 px-3 text-right">Min Order</th>
              <th className="py-2.5 px-3 text-right">Reliability</th>
              <th className="py-2.5 px-3 text-right">On-Time</th>
              <th className="py-2.5 px-4">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {suppliers.map((s) => (
              <tr key={s.id} className="hover:bg-slate-50">
                <td className="py-2.5 px-4">
                  <div className="font-medium text-slate-900">{s.name}</div>
                  <div className="text-slate-500 font-mono">{s.code} · {s.country}</div>
                </td>
                <td className="py-2.5 px-3 text-slate-700">{s.paymentTerms} · {s.leadTimeDays} days</td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatGbp(s.minOrderValueGbp)}</td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">{s.reliabilityScore}%</td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">{s.onTimeDeliveryRate}%</td>
                <td className="py-2.5 px-4"><StatusText status={s.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
