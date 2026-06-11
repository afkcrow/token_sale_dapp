import React from "react";
import {
  ConnectionProvider,
  WalletProvider,
} from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import App from "./components/App";

const RPC_URL = import.meta.env.VITE_RPC_URL || "http://127.0.0.1:8899";

export default function WalletWrapper() {
  // Phantom (and other modern wallets) register themselves via the Wallet
  // Standard, so we don't pass explicit adapters. The empty array lets the
  // provider auto-detect them — passing PhantomWalletAdapter as well creates a
  // duplicate/legacy entry that no longer opens the wallet popup.
  return (
    <ConnectionProvider endpoint={RPC_URL}>
      <WalletProvider wallets={[]} autoConnect={false}>
        <WalletModalProvider>
          <App />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
