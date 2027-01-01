import { Undo2, X } from 'lucide-react';

export interface ToastNotice {
  id: number;
  message: string;
  undoable: boolean;
}

interface ActionToastProps {
  toast: ToastNotice | null;
  canUndo: boolean;
  onUndo: () => void;
  onDismiss: () => void;
}

export function ActionToast({ toast, canUndo, onUndo, onDismiss }: ActionToastProps) {
  if (!toast) return null;

  return (
    <div className="action-toast" role="status" aria-live="polite">
      <span className="action-toast-msg">{toast.message}</span>
      {toast.undoable && canUndo && (
        <button
          type="button"
          className="action-toast-undo"
          onClick={() => {
            onUndo();
            onDismiss();
          }}
        >
          <Undo2 size={13} />
          <span>Undo</span>
        </button>
      )}
      <button
        type="button"
        className="action-toast-dismiss"
        onClick={onDismiss}
        aria-label="Dismiss notification"
      >
        <X size={13} />
      </button>
    </div>
  );
}
