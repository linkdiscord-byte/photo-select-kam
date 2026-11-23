import { Check } from 'lucide-react';
import type { WorkflowStepId } from '../types/photo';

interface WorkflowStepperProps {
  currentStep: WorkflowStepId;
  completedSteps: Set<WorkflowStepId>;
  canAccessConfirm: boolean;
  canAccessReview: boolean;
  isScanning: boolean;
  onSelectStep: (step: WorkflowStepId) => void;
}

const STEPS: { id: WorkflowStepId; num: number; label: string }[] = [
  { id: 'import', num: 1, label: 'IMPORT' },
  { id: 'settings', num: 2, label: 'SETTINGS' },
  { id: 'confirm', num: 3, label: 'CONFIRM' },
  { id: 'process', num: 4, label: 'PROCESS' },
  { id: 'review', num: 5, label: 'REVIEW' },
  { id: 'export', num: 6, label: 'EXPORT' },
];

export default function WorkflowStepper({
  currentStep,
  completedSteps,
  canAccessConfirm,
  canAccessReview,
  isScanning,
  onSelectStep,
}: WorkflowStepperProps) {
  const isStepDisabled = (id: WorkflowStepId) => {
    if (isScanning && id !== 'process') return true;
    switch (id) {
      case 'import':
      case 'settings':
        return false;
      case 'confirm':
        return !canAccessConfirm;
      case 'process':
        return !isScanning && !canAccessReview && !completedSteps.has('process');
      case 'review':
      case 'export':
        return !canAccessReview;
      default:
        return false;
    }
  };

  return (
    <nav
      aria-label="Workflow steps"
      className="bg-ps-card border-b border-ps-border px-5 py-2.5 shrink-0"
    >
      <ol className="flex items-center justify-between gap-2 max-w-[1280px] mx-auto overflow-x-auto">
        {STEPS.map((step, index) => {
          const isActive = currentStep === step.id;
          const isCompleted = completedSteps.has(step.id) && !isActive;
          const disabled = isStepDisabled(step.id);

          return (
            <li key={step.id} className="flex items-center flex-1 min-w-fit">
              <button
                type="button"
                disabled={disabled}
                onClick={() => onSelectStep(step.id)}
                className={`flex items-center gap-2.5 px-3 py-1.5 rounded-xl text-xs font-semibold tracking-wide transition-all whitespace-nowrap ${
                  isActive
                    ? 'bg-ps-blue text-white shadow-sm'
                    : isCompleted
                      ? 'bg-ps-success-bg text-ps-success hover:bg-ps-success-bg border border-ps-success-border'
                      : disabled
                        ? 'text-ps-muted/60 cursor-not-allowed'
                        : 'text-ps-text hover:bg-ps-bg'
                }`}
              >
                <span
                  className={`w-5 h-5 rounded-full text-[11px] font-mono flex items-center justify-center shrink-0 ${
                    isActive
                      ? 'bg-white text-ps-blue font-bold'
                      : isCompleted
                        ? 'bg-ps-success text-white'
                        : disabled
                          ? 'bg-ps-border text-ps-muted'
                          : 'bg-ps-bg text-ps-blue border border-ps-border'
                  }`}
                >
                  {isCompleted ? <Check size={12} strokeWidth={3} /> : step.num}
                </span>
                <span>{step.label}</span>
              </button>

              {index < STEPS.length - 1 && (
                <div
                  className={`hidden lg:block flex-1 h-[2px] mx-2 rounded-full transition-colors ${
                    completedSteps.has(step.id) ? 'bg-ps-success/50' : 'bg-ps-border'
                  }`}
                />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
