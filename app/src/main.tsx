import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import { AuthGate } from "./auth";
import { refreshMe } from "./hooks/useMe";
import "./styles.css";

// The app is loaded only once the reader is signed in. That is also what lets a returning
// sign-in put the reader's place back in the address before the app reads it (state/store.tsx
// takes the first screen from the hash when it loads).
const App = lazy(() => import("./App"));
const loadAccount = () => void refreshMe();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthGate onUserChange={loadAccount}>
      <Suspense fallback={<div className="gate"><p className="gate-wait" role="status">Loading…</p></div>}>
        <App />
      </Suspense>
    </AuthGate>
  </React.StrictMode>,
);
