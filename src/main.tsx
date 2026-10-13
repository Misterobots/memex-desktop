import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

const root = ReactDOM.createRoot(document.getElementById("root")!);

// Dev server only: `/?mock=loadout` opens a scenario gallery of the Loadout builder
// against a fake bridge. The branch is dead code in a production build.
if (import.meta.env.DEV && new URLSearchParams(window.location.search).get("mock") === "loadout") {
  void import("./dev/LoadoutMock").then(({ LoadoutMock }) => root.render(<LoadoutMock />));
} else {
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
