import React from 'react';

interface State {
  error: Error | null;
}

export class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[E.D.I.T.H. ErrorBoundary]', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleResetAndReload = () => {
    try {
      const keys = [
        'edith.hud.settings.v6',
        'edith.hud.settings.v5',
        'edith.hud.settings.v4',
        'edith.hud.settings.v3',
        'edith.hud.log',
        'edith.hud.folded.v1',
        'edith.settings',
      ];
      for (const k of keys) localStorage.removeItem(k);
    } catch {
      // Ignore storage access errors in restricted contexts.
    }
    window.location.reload();
  };

  render() {
    if (!this.state.error) return this.props.children;
    const msg = this.state.error.message || String(this.state.error);
    return (
      <div
        role="alert"
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#08090c',
          color: '#f3f4f6',
          padding: 24,
          fontFamily: '"Plus Jakarta Sans", system-ui, sans-serif',
        }}
      >
        <div
          style={{
            maxWidth: 560,
            width: '100%',
            background: '#101116',
            border: '1px solid rgba(255, 59, 48, 0.35)',
            borderRadius: 14,
            padding: 24,
          }}
        >
          <div
            style={{
              fontFamily: '"Chakra Petch", system-ui, sans-serif',
              fontSize: 18,
              fontWeight: 700,
              letterSpacing: '0.12em',
              color: '#ff3b30',
              marginBottom: 8,
            }}
          >
            E·D·I·T·H · RUNTIME ERROR
          </div>
          <p style={{ margin: '0 0 12px', fontSize: 14, color: '#d1d5db' }}>
            A client-side error prevented the interface from rendering:
          </p>
          <pre
            style={{
              margin: '0 0 18px',
              padding: 12,
              borderRadius: 8,
              background: '#08090c',
              border: '1px solid rgba(255,255,255,0.08)',
              fontFamily: '"JetBrains Mono", ui-monospace, monospace',
              fontSize: 12,
              color: '#fca5a5',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 200,
              overflow: 'auto',
            }}
          >
            {msg}
          </pre>
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: 0,
                background: '#ff3b30',
                color: '#fff',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Reload
            </button>
            <button
              type="button"
              onClick={this.handleResetAndReload}
              style={{
                padding: '9px 16px',
                borderRadius: 8,
                border: '1px solid rgba(255,255,255,0.16)',
                background: 'transparent',
                color: '#e5e7eb',
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              Reset Saved Settings &amp; Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
