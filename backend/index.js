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
const RPC_URL = process.env.RPC_URL || "http://127.0.0.1:8899";

// No insecure fallback: signing sessions with a known secret would let anyone
// forge tokens, so refuse to start without an explicit JWT_SECRET.
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error("JWT_SECRET is required (set it in backend/.env)");
}

// Browsers that may call this API. Comma-separated list in CORS_ORIGINS;
// defaults to the local Vite dev server (http + the basic-ssl https variant).
const CORS_ORIGINS = (
  process.env.CORS_ORIGINS || "http://localhost:5173,https://localhost:5173"
)
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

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
// Each payment signature can open a session only once; remember spent ones.
const SIGNATURE_TTL_SECONDS = 24 * 3600;
// Reject payments older than this so a stale public signature can't be reused.
const MAX_PAYMENT_AGE_SECONDS = 15 * 60;
// Simple per-IP throttle for the unlock endpoint (which hits the Solana RPC).
// Note: per-IP is only a cheap first layer — it's defeated by IP rotation
// (VPNs/botnets) and can over-block shared NAT. Real DoS protection belongs at
// the edge (CDN/WAF/API gateway). The economic cost of a real payment plus the
// single-use signature claim are what actually prevent session farming.
const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_WINDOW_SECONDS = 60;
// Briefly remember signatures that failed verification for a deterministic
// reason, so repeats are rejected without hitting RPC again.
const NEGATIVE_CACHE_TTL_SECONDS = 60;

const connection = new Connection(RPC_URL, "confirmed");

const app = express();

// If behind a reverse proxy/load balancer, set TRUST_PROXY (e.g. "1" for one
// hop, or a CIDR) so req.ip is the real client and not the proxy. Leave unset
// when exposed directly — blindly trusting X-Forwarded-For lets clients spoof
// their IP and bypass the rate limit.
if (process.env.TRUST_PROXY) {
  const tp = process.env.TRUST_PROXY;
  app.set("trust proxy", /^\d+$/.test(tp) ? Number(tp) : tp === "true" ? true : tp);
}

app.use(express.json());
app.use(cors({ origin: CORS_ORIGINS }));

// ---------------------------------------------------------------------------
// Input validation (cheap — runs before any RPC call)
// ---------------------------------------------------------------------------

// A Solana tx signature is base58-encoded 64 bytes (~86-88 chars). The length
// guard avoids decoding oversized junk.
function isValidSignature(sig) {
  if (typeof sig !== "string" || sig.length < 86 || sig.length > 88) return false;
  try {
    return bs58.decode(sig).length === 64;
  } catch {
    return false;
  }
}

function isValidPublicKey(addr) {
  if (typeof addr !== "string") return false;
  try {
    new PublicKey(addr); // throws on bad base58 / wrong length
    return true;
  } catch {
    return false;
  }
}

// Error whose cause is deterministic for a given signature (so it's safe to
// negative-cache). Transient failures (RPC down, tx not yet confirmed) are
// thrown as plain Errors and must NOT be cached.
function permanentError(message) {
  const err = new Error(message);
  err.permanent = true;
  return err;
}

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
  if (meta.err) throw permanentError("Transaction failed on-chain");

  // Reject stale payments — signatures are public on-chain, so an old one
  // could otherwise be replayed by anyone to open a session.
  if (
    transaction.blockTime &&
    Date.now() / 1000 - transaction.blockTime > MAX_PAYMENT_AGE_SECONDS
  ) {
    throw permanentError("Payment transaction is too old");
  }

  const accountKeys = tx.message.accountKeys.map((k) => k.toString());

  // Find the SPL token-program transfer instruction.
  const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const transferIx = tx.message.instructions.find(
    (ix) => accountKeys[ix.programIdIndex] === SPL_TOKEN_PROGRAM
  );
  if (!transferIx) throw permanentError("No token transfer instruction found");

  const source = accountKeys[transferIx.accounts[0]];
  const destination = accountKeys[transferIx.accounts[1]];

  const expectedSource = (
    await getAssociatedTokenAddress(TOKEN_MINT, new PublicKey(walletAddress))
  ).toString();
  const expectedDestination = (
    await getAssociatedTokenAddress(TOKEN_MINT, TREASURY_WALLET)
  ).toString();

  if (source !== expectedSource || destination !== expectedDestination) {
    throw permanentError("Transfer source/destination does not match the gate");
  }

  // Instruction data for an SPL transfer: [3, amount(u64 LE)] = 9 bytes.
  // bs58.decode returns a Uint8Array, so wrap it in a Buffer to read the u64.
  const data = Buffer.from(bs58.decode(transferIx.data));
  if (data.length < 9) {
    throw permanentError("Unexpected transfer instruction data");
  }
  const rawAmount = data.readBigUInt64LE(1);
  if (rawAmount < REQUIRED_AMOUNT) {
    throw permanentError("Transferred amount is below the gate threshold");
  }

  return true;
}

// ---------------------------------------------------------------------------
// Stubbed premium content.
//
// In the original project a Python/PyQt script rendered proprietary output.
// For this portfolio build we generate a placeholder SVG so the gated flow
// works end to end without exposing any real content-generation logic.
// ---------------------------------------------------------------------------

const PUBLIC_DIR = path.join(__dirname, "public");

function renderPremiumContent() {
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

  fs.writeFileSync(path.join(PUBLIC_DIR, "content.svg"), svg);
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

// Per-IP rate limit backed by Redis. Fails open if Redis is unavailable so a
// cache outage doesn't take the whole API down.
async function rateLimit(req, res, next) {
  try {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const key = `rl:${ip}`;
    const count = await redisClient.incr(key);
    if (count === 1) await redisClient.expire(key, RATE_LIMIT_WINDOW_SECONDS);
    if (count > RATE_LIMIT_MAX) {
      return res.status(429).json({ success: false, message: "Too many requests" });
    }
  } catch {
    /* Redis down — don't block traffic */
  }
  next();
}

// Require a valid session bearer token. The wallet is taken from the verified
// token, never from a client-supplied query param, and must still match the
// active server-side session (so logout/expiry is enforced).
async function requireSession(req, res, next) {
  const [scheme, token] = (req.headers.authorization || "").split(" ");
  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({ success: false, message: "Missing bearer token" });
  }
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).json({ success: false, message: "Invalid or expired token" });
  }
  const stored = await redisClient.get(payload.walletAddress);
  if (!stored || stored !== token) {
    return res.status(401).json({ success: false, message: "Session expired or not verified" });
  }
  req.walletAddress = payload.walletAddress;
  next();
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

app.post("/unlock", rateLimit, async (req, res) => {
  const { signature, walletAddress } = req.body;

  // Cheap input validation BEFORE any RPC call — rejects malformed/garbage
  // floods without spending an RPC lookup on them.
  if (!isValidSignature(signature) || !isValidPublicKey(walletAddress)) {
    return res
      .status(400)
      .json({ success: false, message: "Missing or invalid signature/walletAddress" });
  }

  try {
    // Short-circuit signatures that recently failed for a deterministic reason,
    // so repeats don't hit RPC again.
    if (await redisClient.get(`badsig:${signature}`)) {
      return res.status(400).json({ success: false, message: "Could not verify payment" });
    }

    await verifyGatePayment(signature, walletAddress);

    // Replay protection: claim the payment signature atomically; if it was
    // already used, refuse to open another session for it.
    const claimed = await redisClient.set(`sig:${signature}`, walletAddress, {
      NX: true,
      EX: SIGNATURE_TTL_SECONDS,
    });
    if (claimed === null) {
      return res.status(400).json({ success: false, message: "Payment already used" });
    }

    const token = jwt.sign({ walletAddress }, JWT_SECRET, { expiresIn: "1h" });
    await redisClient.set(walletAddress, token, { EX: SESSION_TTL_SECONDS });
    res.json({ success: true, token });
  } catch (error) {
    // Only cache deterministic failures — never transient ones (RPC down, tx
    // not yet confirmed), so a legit user retrying isn't locked out.
    if (error.permanent) {
      redisClient
        .set(`badsig:${signature}`, "1", { EX: NEGATIVE_CACHE_TTL_SECONDS })
        .catch(() => {});
    }
    console.error("unlock failed:", error.message);
    res.status(400).json({ success: false, message: "Could not verify payment" });
  }
});

app.get("/access", requireSession, (req, res) => {
  res.json({ success: true });
});

app.get("/content", requireSession, (req, res) => {
  try {
    renderPremiumContent();
    res.json({ success: true, contentUrl: "/content.svg" });
  } catch (error) {
    console.error("content render failed:", error.message);
    res.status(500).json({ success: false, message: "Could not load content" });
  }
});

app.use(express.static(PUBLIC_DIR));

app.listen(PORT, () =>
  console.log(`Backend running on http://localhost:${PORT}`)
);
