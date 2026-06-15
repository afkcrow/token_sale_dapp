import React, { useCallback, useEffect, useMemo, useState } from "react";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { AnchorProvider, Program, BN } from "@coral-xyz/anchor";
import {
  useConnection,
  useWallet,
  useAnchorWallet,
} from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import {
  getAssociatedTokenAddress,
  getAccount,
  createTransferInstruction,
  createAssociatedTokenAccountInstruction,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { toast, ToastContainer } from "react-toastify";
import idl from "../idl/token_sale_project.json";
import DisclaimerModal from "./DisclaimerModal";

const PROGRAM_ID = new PublicKey(idl.address);
const SALE_CONFIG_SEED = "sale_config";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:3001";
const TREASURY_WALLET = import.meta.env.VITE_TREASURY_WALLET || "";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const saleConfigPda = PublicKey.findProgramAddressSync(
  [Buffer.from(SALE_CONFIG_SEED)],
  PROGRAM_ID
)[0];

function formatCountdown(seconds) {
  if (seconds <= 0) return "0s";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`, `${s}s`]
    .filter(Boolean)
    .join(" ");
}

// ---------------------------------------------------------------------------
// Token sale panel
// ---------------------------------------------------------------------------

function SalePanel({ program, sale, reloadSale, now }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [numTokens, setNumTokens] = useState("");
  const [busy, setBusy] = useState(false);

  const startTs = sale ? sale.startTs.toNumber() : null;
  const endTs = sale ? sale.endTs.toNumber() : null;
  const priceCents = sale ? sale.tokenPriceCents.toNumber() : 0;

  const status = !sale
    ? "uninitialized"
    : now < startTs
    ? "upcoming"
    : now < endTs
    ? "open"
    : "ended";

  // Display cost in USDC: tokens * priceCents / 100.
  const costUsdc =
    numTokens && priceCents ? (Number(numTokens) * priceCents) / 100 : 0;

  const handleBuy = async () => {
    if (!program || !publicKey || !sale) return;
    const tokens = parseInt(numTokens, 10);
    if (!tokens || tokens <= 0) {
      toast.error("Enter a valid number of tokens");
      return;
    }
    if (status !== "open") {
      toast.error(`Sale is ${status}`);
      return;
    }

    setBusy(true);
    try {
      const { tokenMint, usdcMint, tokenDecimals } = sale;
      const amountBase = new BN(tokens).mul(
        new BN(10).pow(new BN(tokenDecimals))
      );

      const buyerUsdc = await getAssociatedTokenAddress(usdcMint, publicKey);
      const buyerToken = await getAssociatedTokenAddress(tokenMint, publicKey);
      const vaultUsdc = await getAssociatedTokenAddress(
        usdcMint,
        saleConfigPda,
        true
      );
      const vault = await getAssociatedTokenAddress(
        tokenMint,
        saleConfigPda,
        true
      );

      // The buyer must already hold a funded USDC account to pay.
      try {
        await getAccount(connection, buyerUsdc);
      } catch {
        toast.error("You need a funded USDC token account to buy");
        setBusy(false);
        return;
      }

      // Create the buyer's token account on the fly if it doesn't exist yet.
      const preInstructions = [];
      try {
        await getAccount(connection, buyerToken);
      } catch {
        preInstructions.push(
          createAssociatedTokenAccountInstruction(
            publicKey,
            buyerToken,
            publicKey,
            tokenMint
          )
        );
      }

      const sig = await program.methods
        .purchase(amountBase)
        .accounts({
          saleConfig: saleConfigPda,
          buyer: publicKey,
          buyerUsdc,
          vaultUsdc,
          buyerToken,
          vault,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .preInstructions(preInstructions)
        .rpc();

      toast.success(`Purchased ${tokens} tokens`);
      console.log("purchase signature:", sig);
      setNumTokens("");
      reloadSale();
    } catch (err) {
      console.error(err);
      toast.error(`Purchase failed: ${err.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2>Token Sale</h2>
        <span className={`badge badge-${status}`}>{status}</span>
      </div>

      {!sale && (
        <p className="muted">
          The sale is not initialized on this cluster yet. Run the initialize
          script from the program repo, then refresh.
        </p>
      )}

      {sale && (
        <>
          <dl className="stats">
            <div>
              <dt>Price</dt>
              <dd>${(priceCents / 100).toFixed(2)} / token</dd>
            </div>
            <div>
              <dt>{status === "upcoming" ? "Starts in" : "Ends in"}</dt>
              <dd>
                {status === "upcoming"
                  ? formatCountdown(startTs - now)
                  : status === "open"
                  ? formatCountdown(endTs - now)
                  : "—"}
              </dd>
            </div>
          </dl>

          <label className="field-label" htmlFor="numTokens">
            Number of tokens
          </label>
          <input
            id="numTokens"
            type="number"
            min="1"
            value={numTokens}
            onChange={(e) => setNumTokens(e.target.value)}
            placeholder="e.g. 100"
          />
          <p className="cost-preview">
            Estimated cost: <strong>{costUsdc.toFixed(2)} USDC</strong>
          </p>

          <button
            className="btn btn-primary"
            onClick={handleBuy}
            disabled={busy || !publicKey || status !== "open"}
          >
            {busy ? "Processing…" : "Buy tokens"}
          </button>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Premium content panel (backend-gated)
// ---------------------------------------------------------------------------

function PremiumPanel({ program, sale }) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [verified, setVerified] = useState(false);
  const [contentUrl, setContentUrl] = useState(null);
  const [busy, setBusy] = useState(false);

  // The gate accepts a fixed payment of 1000 tokens to the treasury.
  const GATE_AMOUNT = 1000;

  // Session bearer token is stored per-wallet so a reload keeps the 1h session.
  const tokenKey = publicKey ? `sessionToken:${publicKey.toString()}` : null;

  const checkStatus = useCallback(async () => {
    if (!tokenKey) return;
    const token = localStorage.getItem(tokenKey);
    if (!token) {
      setVerified(false);
      return;
    }
    try {
      const res = await fetch(`${API_URL}/access`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setVerified(Boolean(data.success));
    } catch {
      // Backend offline — leave gate locked.
    }
  }, [tokenKey]);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  // Poll the (stubbed) content once unlocked.
  useEffect(() => {
    if (!verified || !tokenKey) return;
    let active = true;
    const fetchContent = async () => {
      const token = localStorage.getItem(tokenKey);
      if (!token) return;
      try {
        const res = await fetch(`${API_URL}/content`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (active && data.success) {
          setContentUrl(`${API_URL}${data.contentUrl}?t=${Date.now()}`);
        }
      } catch {
        /* ignore */
      }
    };
    fetchContent();
    const id = setInterval(fetchContent, 3000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [verified, tokenKey]);

  const handleUnlock = async () => {
    if (!program || !publicKey || !sale) return;
    if (!TREASURY_WALLET) {
      toast.error("Treasury wallet is not configured");
      return;
    }
    setBusy(true);
    try {
      const treasury = new PublicKey(TREASURY_WALLET);
      const { tokenMint, tokenDecimals } = sale;
      const amount = new BN(GATE_AMOUNT).mul(
        new BN(10).pow(new BN(tokenDecimals))
      );

      const source = await getAssociatedTokenAddress(tokenMint, publicKey);
      const destination = await getAssociatedTokenAddress(tokenMint, treasury);

      const ix = createTransferInstruction(
        source,
        destination,
        publicKey,
        BigInt(amount.toString())
      );
      const tx = new Transaction().add(ix);
      const signature = await sendTransaction(tx, connection);
      await connection.confirmTransaction(signature, "confirmed");

      // Ask the backend to verify the payment and open a session.
      const res = await fetch(`${API_URL}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signature,
          walletAddress: publicKey.toString(),
        }),
      });
      const data = await res.json();
      if (data.success && data.token) {
        // Persist the session bearer token; gated requests send it as Authorization.
        if (tokenKey) localStorage.setItem(tokenKey, data.token);
        toast.success("Unlocked premium content");
        setVerified(true);
      } else {
        toast.error(data.message || "Verification failed");
      }
    } catch (err) {
      console.error(err);
      toast.error(`Unlock failed: ${err.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2>Premium content</h2>
        <span className={`badge ${verified ? "badge-open" : "badge-ended"}`}>
          {verified ? "unlocked" : "locked"}
        </span>
      </div>

      {!verified && (
        <>
          <p className="muted">
            Pay {GATE_AMOUNT} tokens to the treasury to unlock the
            members-only content feed. The backend verifies the on-chain
            transfer and opens a one-hour session.
          </p>
          <button
            className="btn btn-secondary"
            onClick={handleUnlock}
            disabled={busy || !publicKey || !sale || !TREASURY_WALLET}
          >
            {busy ? "Unlocking…" : `Unlock for ${GATE_AMOUNT} tokens`}
          </button>
        </>
      )}

      {verified && (
        <div className="content-feed">
          {contentUrl ? (
            <img src={contentUrl} alt="Premium content" />
          ) : (
            <p className="muted">Loading feed…</p>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Event log
// ---------------------------------------------------------------------------

function EventLog({ program, reloadSale }) {
  const [events, setEvents] = useState([]);

  useEffect(() => {
    if (!program) return;
    const ids = [];
    const names = [
      "SalePurchase",
      "PriceUpdated",
      "SaleInitialized",
      "SaleClosed",
    ];
    for (const name of names) {
      try {
        ids.push(
          program.addEventListener(name, (data) => {
            setEvents((prev) =>
              [{ name, data, ts: Date.now() }, ...prev].slice(0, 8)
            );
            reloadSale();
          })
        );
      } catch {
        /* event not in IDL */
      }
    }
    return () => {
      ids.forEach((id) => program.removeEventListener(id));
    };
  }, [program, reloadSale]);

  if (events.length === 0) return null;

  return (
    <section className="card">
      <div className="card-header">
        <h2>On-chain events</h2>
      </div>
      <ul className="event-list">
        {events.map((e, i) => (
          <li key={i}>
            <span className="event-name">{e.name}</span>
            <span className="event-time">
              {new Date(e.ts).toLocaleTimeString()}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Root component
// ---------------------------------------------------------------------------

export default function App() {
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const { publicKey } = useWallet();

  const [showDisclaimer, setShowDisclaimer] = useState(
    () => localStorage.getItem("agreedToDisclaimer") !== "true"
  );
  const [sale, setSale] = useState(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const program = useMemo(() => {
    if (!wallet) return null;
    const provider = new AnchorProvider(connection, wallet, {
      commitment: "confirmed",
    });
    return new Program(idl, provider);
  }, [connection, wallet]);

  const reloadSale = useCallback(async () => {
    if (!program) return;
    try {
      const state = await program.account.icoState.fetch(saleConfigPda);
      setSale(state);
    } catch {
      setSale(null); // not initialized on this cluster
    }
  }, [program]);

  useEffect(() => {
    reloadSale();
  }, [reloadSale]);

  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  const handleAgree = () => {
    localStorage.setItem("agreedToDisclaimer", "true");
    setShowDisclaimer(false);
  };

  return (
    <div className="app">
      {showDisclaimer && <DisclaimerModal onAgree={handleAgree} />}

      <header className="app-header">
        <h1>Token Sale dApp</h1>
        <WalletMultiButton />
      </header>

      {!publicKey ? (
        <p className="muted center">Connect a wallet to get started.</p>
      ) : (
        <main className="grid">
          <SalePanel
            program={program}
            sale={sale}
            reloadSale={reloadSale}
            now={now}
          />
          <PremiumPanel program={program} sale={sale} />
          <EventLog program={program} reloadSale={reloadSale} />
        </main>
      )}

      <ToastContainer position="bottom-right" theme="dark" />
    </div>
  );
}
