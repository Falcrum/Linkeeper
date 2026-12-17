import { Component, type ReactNode } from "react";
import { RotateCcw, TriangleAlert } from "lucide-react";
import { Button, Card } from "../ui";

/** Błąd w jednym widoku nie wyłącza całej aplikacji – pokazujemy go i pozwalamy spróbować ponownie. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("Linkeeper view crashed:", error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <Card className="soon">
        <div>
          <div className="soon__icon" style={{ color: "var(--danger, #d1242f)" }}><TriangleAlert /></div>
          <h2 className="soon__title">Coś poszło nie tak w tym widoku</h2>
          <p className="soon__desc">Twoje zakładki są bezpieczne – nic nie zostało zapisane. Spróbuj ponownie albo przejdź do innego widoku.</p>
          <pre className="error-details">{error.message}</pre>
          <div style={{ marginTop: 16, display: "flex", justifyContent: "center" }}>
            <Button variant="accent" icon={<RotateCcw />} onClick={() => this.setState({ error: null })}>Spróbuj ponownie</Button>
          </div>
        </div>
      </Card>
    );
  }
}
