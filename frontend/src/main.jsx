import React from "react";
import { createRoot } from "react-dom/client";
import WalletWrapper from "./WalletWrapper";
import "react-toastify/dist/ReactToastify.css";
import "./styles/App.css";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <WalletWrapper />
  </React.StrictMode>
);
