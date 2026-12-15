import { ShieldCheck, ArrowRight, Database, Bot, Globe } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function LoginScreen() {
  const { signInWithGoogle, authError, signingIn } = useAuth();

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center px-6 py-12">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="bg-slate-900 text-white p-8 lg:p-10 flex flex-col justify-between">
          <div>
            <p className="text-xs font-mono tracking-wider text-slate-400">UK WHOLESALE OPERATIONS</p>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight text-white font-display">
              Meridian WholesaleOS
            </h1>
            <p className="mt-3 text-sm text-slate-300 leading-relaxed">
              Central command platform for supplier sourcing, third-party warehouse fulfilment, landed cost profitability, and automated eBay UK trading.
            </p>
          </div>

          <div className="mt-10 space-y-5 border-t border-slate-800 pt-6">
            <div className="flex items-start gap-3">
              <Database className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-white">PostgreSQL Authoritative Ledger</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Transactional stock reservations, supplier POs, and UK financial reconciliation.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Bot className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-white">11 Specialised Gemini AI Agents</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Autonomous research and analysis gated by human financial approval.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Globe className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-white">eBay UK &amp; 3PL Adapter Architecture</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Official eBay Developer APIs (Sandbox-first) and provider-agnostic warehouse integration.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="p-8 lg:p-10 flex flex-col justify-center">
          <div className="flex items-center gap-2 text-slate-700 text-xs font-medium">
            <ShieldCheck className="w-4 h-4 text-blue-700" />
            <span>Authenticated Operator Access</span>
          </div>
          <h2 className="mt-3 text-xl font-semibold text-slate-900 font-display">
            Sign in to Operations Console
          </h2>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            Access purchasing approvals, warehouse inventory reconciliation, eBay UK listings, and financial reports.
          </p>

          {authError && (
            <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700" role="alert">
              {authError}
            </div>
          )}

          <button
            type="button"
            disabled={signingIn}
            onClick={() => void signInWithGoogle()}
            className="mt-6 w-full inline-flex items-center justify-center gap-2 px-5 py-3 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>{signingIn ? 'Signing in with Google...' : 'Continue with Google'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <p className="mt-6 text-xs text-slate-500 leading-relaxed">
            All sessions are verified via Firebase ID tokens and logged in the PostgreSQL audit trail in compliance with UK GDPR data minimisation.
          </p>
        </div>
      </div>
    </div>
  );
}
