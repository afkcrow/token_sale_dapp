import React from "react";

export default function DisclaimerModal({ onAgree }) {
  return (
    <div className="modal-overlay">
      <div className="modal-card">
        <h2>Before you continue</h2>
        <p>
          This is a demonstration token sale dApp that runs against a local /
          test Solana cluster. The token has no monetary value, and nothing here
          is financial advice. Connect a test wallet to explore the on-chain
          purchase flow.
        </p>
        <button className="btn btn-primary" onClick={onAgree}>
          I understand
        </button>
      </div>
    </div>
  );
}
