'use client';

import React, { useState } from 'react';
import { X, XCircle } from 'lucide-react';
import { REJECTION_REASONS } from './stageMeta';

interface RejectionReasonModalProps {
  isOpen: boolean;
  targetLabel: string;
  onCancel: () => void;
  onConfirm: (reason?: string) => void;
}

export default function RejectionReasonModal({
  isOpen,
  targetLabel,
  onCancel,
  onConfirm,
}: RejectionReasonModalProps) {
  const [selectedPreset, setSelectedPreset] = useState<string>('');
  const [customReason, setCustomReason] = useState<string>('');

  if (!isOpen) return null;

  const finalReason = (customReason.trim() || selectedPreset).trim() || undefined;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onConfirm(finalReason);
    setSelectedPreset('');
    setCustomReason('');
  };

  const handleClose = () => {
    setSelectedPreset('');
    setCustomReason('');
    onCancel();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rejection-reason-title"
      onClick={handleClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <XCircle className="w-4 h-4 text-rose-600" />
            <h3 id="rejection-reason-title" className="text-sm font-bold text-slate-900">
              Move {targetLabel} to Rejected
            </h3>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1 text-slate-400 hover:text-slate-600 rounded-lg transition cursor-pointer"
            aria-label="Cancel rejection"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-slate-500">
            Optionally record why this decision was made (visible in stage history and audit logs).
          </p>

          <div className="flex flex-wrap gap-1.5">
            {REJECTION_REASONS.map((reason) => {
              const active = selectedPreset === reason;
              return (
                <button
                  key={reason}
                  type="button"
                  onClick={() => setSelectedPreset(active ? '' : reason)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
                    active
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-rose-300'
                  }`}
                >
                  {reason}
                </button>
              );
            })}
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
              Additional Context (Optional)
            </label>
            <textarea
              rows={2}
              value={customReason}
              onChange={(e) => setCustomReason(e.target.value)}
              placeholder="e.g., Strong backend fundamentals, but lacks Kubernetes production depth..."
              className="w-full px-3 py-2 text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-rose-500 resize-none"
            />
          </div>
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleClose}
            className="px-3.5 py-2 text-xs font-bold text-slate-600 hover:text-slate-800 rounded-xl transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-2 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl transition shadow-xs cursor-pointer"
          >
            Confirm Reject
          </button>
        </div>
      </form>
    </div>
  );
}
