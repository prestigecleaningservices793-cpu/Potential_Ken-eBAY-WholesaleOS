import { decryptSecret } from '../utils/crypto.ts';

export interface WarehouseAdapterConfig {
  id: number;
  name: string;
  code: string;
  providerType: string;
  apiBaseUrl: string | null;
  authType: string;
  encryptedCredentials: string | null;
  configJson: Record<string, unknown>;
}

export interface InboundNoticePayload {
  poNumber: string;
  supplierName: string;
  expectedDate: string | null;
  items: Array<{ sku: string; title: string; quantityExpected: number }>;
}

export interface FulfilmentOrderPayload {
  externalOrderId: string;
  buyerPostcode: string;
  shippingCity: string;
  items: Array<{ sku: string; title: string; quantity: number }>;
}

export interface WarehouseConnectionTestResult {
  connected: boolean;
  providerType: string;
  latencyMs: number;
  message: string;
}

export interface WarehouseFulfilmentSubmission {
  accepted: boolean;
  warehouseRequestId: string;
  estimatedDispatchWindow: string;
  rawResponse: Record<string, unknown>;
}

export interface WarehouseDispatchStatus {
  warehouseRequestId: string;
  status: 'acknowledged' | 'picking' | 'packing' | 'dispatched';
  trackingNumber?: string;
  carrier?: string;
  shippingCostGbp?: number;
  dispatchedAt?: string;
}

export interface IWarehouseAdapter {
  testConnection(): Promise<WarehouseConnectionTestResult>;
  notifyInboundDelivery(payload: InboundNoticePayload): Promise<{ acknowledged: boolean; asnRef: string }>;
  submitFulfilmentOrder(payload: FulfilmentOrderPayload): Promise<WarehouseFulfilmentSubmission>;
  getFulfilmentStatus(warehouseRequestId: string): Promise<WarehouseDispatchStatus>;
}

/**
 * Development mock 3PL adapter used until the merchant selects a live UK fulfilment warehouse
 * and provides API credentials & documentation.
 */
class Mock3PLWarehouseAdapter implements IWarehouseAdapter {
  private config: WarehouseAdapterConfig;

  constructor(config: WarehouseAdapterConfig) {
    this.config = config;
  }

  async testConnection(): Promise<WarehouseConnectionTestResult> {
    return {
      connected: true,
      providerType: 'mock_3pl',
      latencyMs: 14,
      message: `Development Mock 3PL Adapter (${this.config.name}) healthy. Ready to swap for live warehouse API once selected.`,
    };
  }

  async notifyInboundDelivery(payload: InboundNoticePayload) {
    return {
      acknowledged: true,
      asnRef: `ASN-${payload.poNumber}`,
    };
  }

  async submitFulfilmentOrder(payload: FulfilmentOrderPayload): Promise<WarehouseFulfilmentSubmission> {
    const suffix = payload.externalOrderId.replace(/[^A-Za-z0-9]/g, '').slice(-8);
    return {
      accepted: true,
      warehouseRequestId: `WH-MOCK-${suffix}-${Date.now().toString().slice(-4)}`,
      estimatedDispatchWindow: 'Same-day dispatch before 16:00 GMT',
      rawResponse: {
        adapter: 'mock_3pl',
        postcodePrefix: payload.buyerPostcode.split(' ')[0] || 'UK',
        itemCount: payload.items.reduce((sum, i) => sum + i.quantity, 0),
      },
    };
  }

  async getFulfilmentStatus(warehouseRequestId: string): Promise<WarehouseDispatchStatus> {
    return {
      warehouseRequestId,
      status: 'dispatched',
      carrier: 'Royal Mail Tracked 48',
      trackingNumber: `RM${warehouseRequestId.slice(-8)}GB`,
      shippingCostGbp: 3.45,
      dispatchedAt: new Date().toISOString(),
    };
  }
}

/**
 * Generic REST API warehouse adapter for connecting to any third-party UK 3PL (e.g. Mintsoft,
 * ShipBob, Huboo, James & James, or custom WMS) without modifying core business logic.
 */
class CustomRestWarehouseAdapter implements IWarehouseAdapter {
  private config: WarehouseAdapterConfig;

  constructor(config: WarehouseAdapterConfig) {
    this.config = config;
  }

  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.config.encryptedCredentials) {
      const apiKey = decryptSecret(this.config.encryptedCredentials);
      headers.Authorization = `Bearer ${apiKey}`;
    } else if (process.env.WAREHOUSE_API_KEY) {
      headers.Authorization = `Bearer ${process.env.WAREHOUSE_API_KEY}`;
    }
    return headers;
  }

  private getBaseUrl(): string {
    const url = this.config.apiBaseUrl || process.env.WAREHOUSE_API_BASE_URL;
    if (!url) {
      throw new Error('Warehouse API base URL is not configured.');
    }
    return url.replace(/\/$/, '');
  }

  async testConnection(): Promise<WarehouseConnectionTestResult> {
    const start = Date.now();
    const baseUrl = this.getBaseUrl();
    const res = await fetch(`${baseUrl}/health`, { headers: this.getHeaders() });
    if (!res.ok) {
      throw new Error(`Warehouse API health check returned HTTP ${res.status}`);
    }
    return {
      connected: true,
      providerType: 'custom_api',
      latencyMs: Date.now() - start,
      message: `Connected to ${baseUrl}`,
    };
  }

  async notifyInboundDelivery(payload: InboundNoticePayload) {
    const baseUrl = this.getBaseUrl();
    const res = await fetch(`${baseUrl}/inbound/asn`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`Warehouse ASN notification failed: HTTP ${res.status}`);
    }
    return (await res.json()) as { acknowledged: boolean; asnRef: string };
  }

  async submitFulfilmentOrder(payload: FulfilmentOrderPayload): Promise<WarehouseFulfilmentSubmission> {
    const baseUrl = this.getBaseUrl();
    const res = await fetch(`${baseUrl}/orders`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`Warehouse order submission failed: HTTP ${res.status}`);
    }
    return (await res.json()) as WarehouseFulfilmentSubmission;
  }

  async getFulfilmentStatus(warehouseRequestId: string): Promise<WarehouseDispatchStatus> {
    const baseUrl = this.getBaseUrl();
    const res = await fetch(`${baseUrl}/orders/${encodeURIComponent(warehouseRequestId)}`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Warehouse status lookup failed: HTTP ${res.status}`);
    }
    return (await res.json()) as WarehouseDispatchStatus;
  }
}

export function createWarehouseAdapter(config: WarehouseAdapterConfig): IWarehouseAdapter {
  if (config.providerType === 'custom_api') {
    return new CustomRestWarehouseAdapter(config);
  }
  return new Mock3PLWarehouseAdapter(config);
}
