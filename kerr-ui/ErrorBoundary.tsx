import { Component, type ErrorInfo, type ReactNode } from "react";
import { redactSecretsInText } from "../shared/redact";

interface Props {
  label?: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
  copied: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, copied: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[kerr] ${this.props.label ?? "View"} crashed:`, error, info.componentStack);
  }

  private retry = () => {
    this.setState({ error: null, copied: false });
  };

  private copyDiagnostics = () => {
    if (!this.state.error) return;
    const payload = JSON.stringify({
      view: this.props.label ?? "App",
      message: redactSecretsInText(this.state.error.message || "Unexpected error"),
      path: `${location.pathname}${location.hash.split("&")[0] ?? ""}`,
      at: new Date().toISOString(),
    }, null, 2);
    void navigator.clipboard?.writeText(payload).then(() => {
      this.setState({ copied: true });
    }, () => undefined);
  };

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty-state" role="alert">
        <strong>{this.props.label ? `${this.props.label} ran into a problem` : "Something went wrong"}</strong>
        <p>{redactSecretsInText(this.state.error.message || "An unexpected error occurred.")}</p>
        <div className="row-actions">
          <button type="button" className="primary small" onClick={this.retry}>Try again</button>
          <button type="button" className="ghost small" onClick={() => location.reload()}>Reload Kerr</button>
          <button type="button" className="ghost small" onClick={this.copyDiagnostics}>
            {this.state.copied ? "Copied diagnostics" : "Copy diagnostics"}
          </button>
        </div>
      </div>
    );
  }
}
