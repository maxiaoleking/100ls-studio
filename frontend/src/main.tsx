import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { registerServiceWorker } from "./utils/pwa";
import { applyMotionPref } from "./utils/motion";
import "@fontsource-variable/inter";
import "@fontsource-variable/nunito";
import "./index.css";

registerServiceWorker();
applyMotionPref();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
