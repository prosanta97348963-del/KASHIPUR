import React, { useState } from 'react';
import { getSupabaseConfig, saveSupabaseConfig, SupabaseConfigState } from '../lib/supabase';
import { SupabaseService, SUPABASE_SQL_SCHEMA } from '../services/supabaseService';
import {
  Database,
  ExternalLink,
  X,
  Check,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Copy,
  Sparkles,
  ShieldAlert,
} from 'lucide-react';

interface SupabaseSetupModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConnected?: () => void;
}

export const SupabaseSetupModal: React.FC<SupabaseSetupModalProps> = ({
  isOpen,
  onClose,
  onConnected,
}) => {
  const [config, setConfig] = useState<SupabaseConfigState>(getSupabaseConfig());
  const [url, setUrl] = useState(config.url);
  const [anonKey, setAnonKey] = useState(config.anonKey);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    tested: boolean;
    success: boolean;
    tablesExist: boolean;
    message: string;
  } | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);

  if (!isOpen) return null;

  const handleTestAndSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = url.trim();
    const cleanKey = anonKey.trim();

    if (!cleanUrl || !cleanKey) {
      setTestResult({
        tested: true,
        success: false,
        tablesExist: false,
        message: 'Please provide both Project URL and Anon/Publishable Key.',
      });
      return;
    }

    if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
      setTestResult({
        tested: true,
        success: false,
        tablesExist: false,
        message: 'Project URL must start with https:// (e.g. https://xyz.supabase.co)',
      });
      return;
    }

    // Save configuration
    const saved = saveSupabaseConfig(cleanUrl, cleanKey);
    setConfig(saved);

    // Test connection
    setIsTesting(true);
    setTestResult(null);
    try {
      const res = await SupabaseService.testConnection();
      setTestResult({
        tested: true,
        success: res.success,
        tablesExist: res.tablesExist,
        message: res.message,
      });

      if (res.success) {
        if (onConnected) onConnected();
      }
    } catch (err: any) {
      setTestResult({
        tested: true,
        success: false,
        tablesExist: false,
        message: err.message || 'Failed to connect to Supabase.',
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(SUPABASE_SQL_SCHEMA);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2500);
    } catch (err) {
      console.warn('Failed to copy SQL:', err);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-2xs flex items-center justify-center p-4 animate-in fade-in duration-150">
      <div className="bg-slate-900 border border-slate-700/80 w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-5 py-4 bg-emerald-700 text-white flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="w-10 h-10 rounded-xl bg-emerald-800 flex items-center justify-center">
              <Database className="w-5 h-5 text-emerald-200" />
            </div>
            <div>
              <h3 className="font-bold text-base leading-tight">Supabase Cloud Database</h3>
              <p className="text-xs text-emerald-100">Connect to sync orders across all sales phones</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-full text-emerald-200 hover:text-white hover:bg-emerald-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-slate-200 text-xs">
          {/* Status Message */}
          {testResult && (
            <div
              className={`p-3 rounded-xl border flex items-start space-x-2.5 ${
                testResult.success && testResult.tablesExist
                  ? 'bg-emerald-950/70 border-emerald-600 text-emerald-200'
                  : testResult.success && !testResult.tablesExist
                  ? 'bg-amber-950/70 border-amber-600 text-amber-200'
                  : 'bg-rose-950/70 border-rose-600 text-rose-200'
              }`}
            >
              {testResult.success ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1">
                <p className="font-bold">
                  {testResult.success && testResult.tablesExist
                    ? 'Connected & Database Ready!'
                    : testResult.success && !testResult.tablesExist
                    ? 'Connected to Project (Run SQL Migration below)'
                    : 'Connection Failed'}
                </p>
                <p className="text-[11px] opacity-90 mt-0.5">{testResult.message}</p>
              </div>
            </div>
          )}

          {/* Form */}
          <form onSubmit={handleTestAndSave} className="space-y-3.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                Supabase Project URL
              </label>
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://your-project.supabase.co"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white text-xs font-mono placeholder:text-slate-500 focus:outline-hidden focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                Supabase Anon / Public Key
              </label>
              <input
                type="text"
                value={anonKey}
                onChange={(e) => setAnonKey(e.target.value)}
                placeholder="sb_publishable_... or your anon key"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white text-xs font-mono placeholder:text-slate-500 focus:outline-hidden focus:border-emerald-500"
              />
              <p className="text-[10px] text-slate-400 mt-1">
                Use only your public <code className="text-emerald-400">anon</code> key. Never enter the service_role key.
              </p>
            </div>

            <div className="flex items-center space-x-2 pt-1">
              <button
                type="submit"
                disabled={isTesting}
                className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl flex items-center justify-center space-x-2 transition-colors disabled:opacity-50"
              >
                {isTesting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Testing Connection...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>Save & Connect</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold rounded-xl transition-colors"
              >
                Close
              </button>
            </div>
          </form>

          {/* SQL Migration Script Box */}
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-xs text-white flex items-center space-x-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                <span>SQL Migration Script</span>
              </span>
              <button
                type="button"
                onClick={handleCopySql}
                className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] rounded-lg flex items-center space-x-1 transition-colors"
              >
                {copiedSql ? (
                  <>
                    <Check className="w-3 h-3" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Copy SQL</span>
                  </>
                )}
              </button>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              If tables are missing, copy this SQL and run it once in your Supabase SQL Editor. It creates tables, safe RLS policies, and the atomic order submission function (<code className="text-emerald-300">submit_sales_order</code>).
            </p>
          </div>

          {/* Environment Variables Note */}
          <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl space-y-1 text-[11px] text-slate-400">
            <p className="font-semibold text-slate-300">Permanent Configuration via Environment Variables:</p>
            <p>
              You can also set <code className="text-amber-300">VITE_SUPABASE_URL</code> and <code className="text-amber-300">VITE_SUPABASE_ANON_KEY</code> in your project's Environment Variables panel.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
