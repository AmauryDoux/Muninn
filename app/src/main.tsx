import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { keepUpdated } from "./update";
import { appFeel } from "./shell";

keepUpdated();
appFeel();

/**
 * A screen that fails to draw must not leave a blank page: an installed app has no reload button, so the only way
 * out would be to close it from the app switcher. Nothing is lost by reloading: the server holds everything.
 */
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("screen failed", error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="card notice" role="alert" style={{ margin: "20vh 16px 0" }}>
        <p>Something went wrong on this screen. Your data is safe.</p>
        <button
          className="btn primary block"
          onClick={() => {
            location.hash = "";
            location.reload();
          }}
        >
          Reload Muninn
        </button>
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
