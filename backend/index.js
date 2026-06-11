const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const jwt = require("jsonwebtoken");
const bs58 = require("bs58");
const {
  Connection,
  PublicKey,
} = require("@solana/web3.js");
const { getAssociatedTokenAddress } = require("@solana/spl-token");
const redisClient = require("./redis");
require("dotenv").config();

// ---------------------------------------------------------------------------
// Configuration (all secrets/addresses come from the environment)
// ---------------------------------------------------------------------------

const PORT = process.env.PORT || 3001;
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const RPC_URL = process.env.RPC_URL || "http://127.0.0.1:8899";

const TOKEN_MINT = process.env.TOKEN_MINT
  ? new PublicKey(process.env.TOKEN_MINT)
  : null;
const TREASURY_WALLET = process.env.TREASURY_WALLET
  ? new PublicKey(process.env.TREASURY_WALLET)
  : null;
const TOKEN_DECIMALS = Number(process.env.TOKEN_DECIMALS || 9);
const GATE_TOKEN_AMOUNT = Number(process.env.GATE_TOKEN_AMOUNT || 1000);
const REQUIRED_AMOUNT = BigInt(GATE_TOKEN_AMOUNT) * 10n ** BigInt(TOKEN_DECIMALS);

const SESSION_TTL_SECONDS = 3600;

const connection = new Connection(RPC_URL, "confirmed");

const app = express();
app.use(express.json());
app.use(cors());

// ---------------------------------------------------------------------------
// On-chain verification: confirm the wallet paid the gate amount to treasury.
// ---------------------------------------------------------------------------

async function verifyGatePayment(signature, walletAddress) {
  if (!TOKEN_MINT || !TREASURY_WALLET) {
    throw new Error("Server is missing TOKEN_MINT / TREASURY_WALLET config");
  }

  const transaction = await connection.getTransaction(signature, {
    maxSupportedTransactionVersion: 0,
  });
  if (!transaction) throw new Error("Transaction not found");

  const { meta, transaction: tx } = transaction;
  if (!meta || !tx) throw new Error("Invalid transaction data");
  if (meta.err) throw new Error("Transaction failed on-chain");

  const accountKeys = tx.message.accountKeys.map((k) => k.toString());

  // Find the SPL token-program transfer instruction.
  const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const transferIx = tx.message.instructions.find(
    (ix) => accountKeys[ix.programIdIndex] === SPL_TOKEN_PROGRAM
  );
  if (!transferIx) throw new Error("No token transfer instruction found");

  const source = accountKeys[transferIx.accounts[0]];
  const destination = accountKeys[transferIx.accounts[1]];

  const expectedSource = (
    await getAssociatedTokenAddress(TOKEN_MINT, new PublicKey(walletAddress))
  ).toString();
  const expectedDestination = (
    await getAssociatedTokenAddress(TOKEN_MINT, TREASURY_WALLET)
  ).toString();

  if (source !== expectedSource || destination !== expectedDestination) {
    throw new Error("Transfer source/destination does not match the gate");
  }

  // Instruction data for an SPL transfer: [3, amount(u64 LE)] = 9 bytes.
  // bs58.decode returns a Uint8Array, so wrap it in a Buffer to read the u64.
  const data = Buffer.from(bs58.decode(transferIx.data));
  if (data.length < 9) {
    throw new Error("Unexpected transfer instruction data");
  }
  const rawAmount = data.readBigUInt64LE(1);
  if (rawAmount < REQUIRED_AMOUNT) {
    throw new Error("Transferred amount is below the gate threshold");
  }

  return true;
}

// ---------------------------------------------------------------------------
// Stubbed premium content visual.
//
// In the original project a Python/PyQt script rendered a proprietary graphic.
// For this portfolio build we generate a placeholder SVG so the gated flow
// works end to end without exposing any real content-generation logic.
// ---------------------------------------------------------------------------

const PUBLIC_DIR = path.join(__dirname, "public");

function renderPlaceholderVisual() {
  if (!fs.existsSync(PUBLIC_DIR)) fs.mkdirSync(PUBLIC_DIR, { recursive: true });

  const points = Array.from({ length: 12 }, (_, i) => {
    const x = 40 + i * 50;
    const y = 220 - Math.round(120 * Math.abs(Math.sin(i + Date.now() / 4000)));
    return `${x},${y}`;
  }).join(" ");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="280" viewBox="0 0 640 280">
  <rect width="640" height="280" fill="#181b22"/>
  <polyline points="${points}" fill="none" stroke="#4f7cff" stroke-width="3"/>
  <text x="20" y="32" fill="#e7e9ee" font-family="sans-serif" font-size="16">Premium content (demo)</text>
  <text x="20" y="262" fill="#8b92a1" font-family="sans-serif" font-size="12">Updated ${new Date().toISOString()}</text>
</svg>`;

  fs.writeFileSync(path.join(PUBLIC_DIR, "visual.svg"), svg);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

app.post("/verify_transaction", async (req, res) => {
  const { signature, walletAddress } = req.body;
  if (!signature || !walletAddress) {
    return res
      .status(400)
      .json({ success: false, message: "Missing signature or walletAddress" });
  }
  try {
    await verifyGatePayment(signature, walletAddress);
    const token = jwt.sign({ walletAddress }, JWT_SECRET, { expiresIn: "1h" });
    await redisClient.set(walletAddress, token, { EX: SESSION_TTL_SECONDS });
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

app.get("/check_transaction", async (req, res) => {
  const { walletAddress } = req.query;
  try {
    const token = await redisClient.get(walletAddress);
    res.json({ success: Boolean(token) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get("/get_visual", async (req, res) => {
  const { walletAddress } = req.query;
  try {
    const token = await redisClient.get(walletAddress);
    if (!token) {
      return res
        .status(401)
        .json({ success: false, message: "Session expired or not verified" });
    }
    renderPlaceholderVisual();
    res.json({ success: true, imageUrl: "/visual.svg" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.use(express.static(PUBLIC_DIR));

app.listen(PORT, () =>
  console.log(`Backend running on http://localhost:${PORT}`)
);
