import React from 'react';
import { AlertTriangle, ArrowLeft, RotateCcw } from 'lucide-react';

interface FeatureErrorBoundaryProps {
  featureName: string;
  onGoHome?: () => void;
  children: React.ReactNode;
}

interface FeatureErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class FeatureErrorBoundary extends React.Component<
  FeatureErrorBoundaryProps,
  FeatureErrorBoundaryState
> {
  constructor(props: FeatureErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): FeatureErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected error in this panel.',
    };
  }

  override componentDidCatch(error: Error): void {
    console.warn(`[Surfie] ${this.props.featureName} recovered from error:`, error);
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <section className="rounded-2xl border border-[#FECACA] bg-white p-4 surfie-card space-y-3">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 text-[#DC2626] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <h2 className="text-xs font-bold text-[#0F172A]">
              {this.props.featureName} hit a hiccup
            </h2>
            <p className="text-[11px] text-[#64748B] mt-1 break-words">
              {this.state.errorMessage}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-1 rounded-xl border border-[#E2E8F0] bg-[#F4F7FB] px-3 py-1.5 text-xs font-bold text-[#2563EB] hover:bg-[#EFF6FF] cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Try Again
          </button>
          {this.props.onGoHome && (
            <button
              type="button"
              onClick={() => {
                this.handleReset();
                this.props.onGoHome?.();
              }}
              className="inline-flex items-center gap-1 rounded-xl border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#475569] hover:bg-[#F4F7FB] cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Home
            </button>
          )}
        </div>
      </section>
    );
  }
}
