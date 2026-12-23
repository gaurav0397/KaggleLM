import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { ToastItem } from '../types/api';

interface ToastContainerProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

const TONE_STYLES = {
  error: {
    border: 'border-rose-500/30',
    bg: 'bg-[#171113]/95',
    icon: AlertCircle,
    iconColor: 'text-rose-400',
  },
  success: {
    border: 'border-emerald-500/30',
    bg: 'bg-[#101714]/95',
    icon: CheckCircle2,
    iconColor: 'text-emerald-400',
  },
  warning: {
    border: 'border-amber-500/30',
    bg: 'bg-[#17140f]/95',
    icon: AlertTriangle,
    iconColor: 'text-amber-400',
  },
  info: {
    border: 'border-violet-500/30',
    bg: 'bg-[#13121a]/95',
    icon: Info,
    iconColor: 'text-violet-400',
  },
} as const;

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-full max-w-sm flex-col gap-2.5"
    >
      {toasts.map((toast) => {
        const style = TONE_STYLES[toast.tone];
        const Icon = style.icon;

        return (
          <div
            key={toast.id}
            role="alert"
            className={`pointer-events-auto flex items-start gap-3 rounded-xl border ${style.border} ${style.bg} p-3.5 shadow-2xl shadow-black/60 backdrop-blur-md transition-all`}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconColor}`} />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-zinc-100">{toast.title}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{toast.message}</p>
              {toast.detail && (
                <pre className="mt-2 max-h-24 overflow-auto rounded-md border border-white/[0.06] bg-black/40 p-2 font-mono text-[10px] leading-snug text-zinc-400 whitespace-pre-wrap break-words">
                  {toast.detail}
                </pre>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="rounded-md p-1 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
