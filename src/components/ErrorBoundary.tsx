import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('Archive ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      let parsedMsg = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed?.error) {
          parsedMsg = `${parsed.operationType || 'firestore'} (${parsed.path || ''}): ${parsed.error}`;
        }
      } catch {
        // Keep plain message
      }

      return (
        <div className="min-h-screen flex items-center justify-center p-8 bg-[var(--bg)] text-[var(--fg)]">
          <div className="max-w-lg w-full border border-[var(--border)] p-6 space-y-4">
            <h1 className="text-lg font-bold">Archive interrupted</h1>
            <p className="text-xs font-mono text-[var(--muted)] break-words">{parsedMsg}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm border border-[var(--fg)] hover:bg-[var(--surface)] cursor-pointer"
            >
              Reload archive
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
