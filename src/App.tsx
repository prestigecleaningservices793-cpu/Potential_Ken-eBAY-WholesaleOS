import { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Package,
  Truck,
  Warehouse,
  ShoppingCart,
  RotateCcw,
  PoundSterling,
  Bot,
  ShieldAlert,
  Settings,
  LogOut,
  Bell,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { apiFetch } from './lib/apiClient';
import { LoginScreen } from './components/LoginScreen';
import { OverviewData, OverviewSection } from './components/OverviewSection';
import { ProductsSection } from './components/ProductsSection';
import { SuppliersPurchasingSection } from './components/SuppliersPurchasingSection';
import { WarehouseInventorySection } from './components/WarehouseInventorySection';
import { EbayOrdersSection } from './components/EbayOrdersSection';
import { ReturnsSection } from './components/ReturnsSection';
import { FinancialsSection } from './components/FinancialsSection';
import { AgentsApprovalsSection } from './components/AgentsApprovalsSection';
import { AutomationSettingsSection } from './components/AutomationSettingsSection';

const NAV_ITEMS = [
  { id: 'overview', label: 'Business Overview', icon: LayoutDashboard },
  { id: 'approvals', label: 'Approval Queue', icon: ShieldAlert },
  { id: 'products', label: 'Products & Pricing', icon: Package },
  { id: 'purchasing', label: 'Suppliers & POs', icon: Truck },
  { id: 'warehouse', label: 'Warehouse & Stock', icon: Warehouse },
  { id: 'orders', label: 'eBay UK & Orders', icon: ShoppingCart },
  { id: 'returns', label: 'Returns & Refunds', icon: RotateCcw },
  { id: 'financials', label: 'Financials & Reports', icon: PoundSterling },
  { id: 'agents', label: 'AI Agents (11)', icon: Bot },
  { id: 'automation', label: 'Automation & Audit', icon: Settings },
];

function WorkspaceShell() {
  const {
    firebaseUser,
    profile,
    loading,
    syncingProfile,
    authError,
    profileError,
    logout,
    refreshProfile,
  } = useAuth();
  const [activeTab, setActiveTab] = useState('overview');
  const [overview, setOverview] = useState<OverviewData | null>(null);

  const loadOverview = useCallback(async () => {
    if (!firebaseUser || !profile || profile.user.uid !== firebaseUser.uid) return;
    try {
      const data = await apiFetch<OverviewData>('/api/dashboard/overview');
      setOverview(data);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        console.error('Overview load error:', err);
      }
    }
  }, [firebaseUser, profile]);

  useEffect(() => {
    if (!firebaseUser || !profile || profile.user.uid !== firebaseUser.uid) {
      setOverview(null);
      return;
    }

    const controller = new AbortController();
    apiFetch<OverviewData>('/api/dashboard/overview', { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) {
          setOverview(data);
        }
      })
      .catch((err) => {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          console.error('Overview load error:', err);
        }
      });

    return () => {
      controller.abort();
    };
  }, [firebaseUser, profile]);

  if (loading || (firebaseUser && syncingProfile && !profile)) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Loading Meridian WholesaleOS...
      </div>
    );
  }

  if (!firebaseUser) {
    return <LoginScreen />;
  }

  if (!profile && profileError) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center px-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900 font-display">
              Session Profile Synchronization Error
            </h2>
            <p className="text-xs text-slate-500">
              Signed in as {firebaseUser.email}, but your operator permissions could not be loaded from PostgreSQL.
            </p>
          </div>
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700" role="alert">
            {profileError}
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void refreshProfile()}
              className="flex-1 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
            >
              Retry Profile Sync
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!profile || profile.user.uid !== firebaseUser.uid) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Synchronizing operator session...
      </div>
    );
  }

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];
  const pendingApprovals = overview?.kpis.pendingApprovals ?? 0;
  const unreadNotifs = overview?.kpis.unreadNotifications ?? 0;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Sidebar Navigation */}
      <aside className="w-full lg:w-64 bg-slate-900 text-slate-200 shrink-0 flex flex-col justify-between">
        <div>
          <div className="px-5 py-5 border-b border-slate-800">
            <p className="text-sm font-semibold text-white font-display tracking-tight">
              Meridian WholesaleOS
            </p>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              {profile?.profile?.companyName || 'UK Wholesale Operations'}
            </p>
          </div>

          <nav className="p-3 space-y-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  {item.id === 'approvals' && pendingApprovals > 0 && (
                    <span className="font-mono text-amber-400">{pendingApprovals}</span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-slate-800 space-y-3">
          {authError && (
            <div className="p-2 bg-red-950/60 border border-red-800 rounded text-[11px] text-red-200">
              {authError}
            </div>
          )}
          <div className="text-xs">
            <p className="font-medium text-white truncate">
              {profile?.user.displayName || firebaseUser.email}
            </p>
            <p className="text-slate-400 capitalize">
              {profile?.user.roleName?.replace(/_/g, ' ') || 'Unassigned'}
              {profile?.user.approvalLimitGbp ? ` · Limit £${Number(profile.user.approvalLimitGbp).toLocaleString('en-GB')}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="w-full flex items-center gap-2 px-3 py-2 text-xs text-slate-300 hover:text-white hover:bg-slate-800 rounded-md cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between gap-8">
          <div className="flex items-center gap-2 text-xs text-slate-500 whitespace-nowrap">
            <span>Operations</span>
            <span aria-hidden="true">/</span>
            <span className="font-medium text-slate-900">{currentNav.label}</span>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <button
              onClick={() => setActiveTab('automation')}
              className="inline-flex items-center gap-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
            >
              <Bell className="w-4 h-4" />
              <span className="font-mono tabular-nums">{unreadNotifs} alerts</span>
            </button>
            <button
              onClick={() => setActiveTab('approvals')}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
            >
              Approvals ({pendingApprovals})
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewSection
              overview={overview}
              onNavigate={setActiveTab}
              onRefresh={loadOverview}
            />
          )}
          {activeTab === 'products' && <ProductsSection onRefreshOverview={loadOverview} />}
          {activeTab === 'purchasing' && (
            <SuppliersPurchasingSection onRefreshOverview={loadOverview} />
          )}
          {activeTab === 'warehouse' && (
            <WarehouseInventorySection onRefreshOverview={loadOverview} />
          )}
          {activeTab === 'orders' && <EbayOrdersSection onRefreshOverview={loadOverview} />}
          {activeTab === 'returns' && <ReturnsSection onRefreshOverview={loadOverview} />}
          {activeTab === 'financials' && <FinancialsSection onRefreshOverview={loadOverview} />}
          {activeTab === 'agents' && (
            <AgentsApprovalsSection mode="agents" onRefreshOverview={loadOverview} />
          )}
          {activeTab === 'approvals' && (
            <AgentsApprovalsSection mode="approvals" onRefreshOverview={loadOverview} />
          )}
          {activeTab === 'automation' && (
            <AutomationSettingsSection onRefreshOverview={loadOverview} />
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <WorkspaceShell />
    </AuthProvider>
  );
}
