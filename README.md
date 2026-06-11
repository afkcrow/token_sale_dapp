# Token Sale dApp

A full-stack Solana application that demonstrates an on-chain token sale and a
backend-gated premium feature.

- **Frontend** — React 18 + Vite. Connects a wallet, reads the on-chain sale
  configuration, previews cost, enforces the sale window with a live countdown,
  submits `purchase` transactions through an Anchor program, and streams program
  events.
- **Backend** — Node/Express + Redis. Verifies an on-chain token payment, issues
  a short-lived JWT session, and serves a gated premium content feed.
- **Program** — the Anchor program this UI talks to lives in a separate
  repository; its generated IDL is vendored at
  `frontend/src/idl/token_sale_project.json`.

## Architecture

```
frontend (Vite/React) ──► Anchor program (purchase / read state / events)
        │
        └──► backend (Express) ──► Redis (sessions)
                     │
                     └──► verifies SPL token payment on-chain, serves gated feed
```

The token sale itself runs entirely on-chain. The backend is an independent gate:
a wallet pays the gate amount to the treasury, the backend confirms the transfer
on-chain, and unlocks a session for the premium feed.

## Prerequisites

- [Node 20](https://nodejs.org) — `.nvmrc` provided (`nvm use` if you have nvm).
- [Docker](https://docs.docker.com/get-docker/) — used **only** to run Redis
  locally. Any Redis reachable on `localhost:6379` works just as well, so a
  native install or [Valkey](https://valkey.io) is a fine substitute.
- *(Optional — only for live on-chain sale data)* A Solana validator with the
  program deployed and the sale initialized. **You don't need this to try the
  app:** the frontend runs and a wallet connects without it — the sale panel
  simply shows "not initialized."

> **Just want to see it run?** Install Node + Docker, then follow Frontend +
> Backend setup below. The wallet connect and UI work immediately; the on-chain
> sale figures appear once a validator with the program is running.

## Setup

### Frontend

```bash
cd frontend
cp env.example .env      # adjust RPC / API / treasury values
npm install
npm run dev              # http://localhost:5173
```

### Backend

Start Redis (cross-platform, runs in Docker, bound to `127.0.0.1` only):

```bash
docker compose up -d     # from the repo root; starts the redis service
```

Then run the backend:

```bash
cd backend
cp env.example .env      # set JWT_SECRET, TOKEN_MINT, TREASURY_WALLET, …
npm install
npm start                # http://localhost:3001
```

### Redis: local vs. production

The backend connects to whatever `REDIS_URL` points at, so the same code runs
in both environments:

- **Local dev** — `docker compose up -d` starts Redis at
  `redis://127.0.0.1:6379` (the default if `REDIS_URL` is unset).
- **Deployment** — point `REDIS_URL` at a managed Redis such as
  [Upstash](https://upstash.com): `rediss://default:<password>@<host>:6379`.
  No code changes — node-redis handles the TLS (`rediss://`) automatically.

## Configuration

| Variable (frontend)    | Purpose                                            |
| ---------------------- | -------------------------------------------------- |
| `VITE_RPC_URL`         | Solana RPC endpoint                                |
| `VITE_API_URL`         | Backend base URL                                   |
| `VITE_TREASURY_WALLET` | Treasury for the unlock payment (hides flow if empty) |

| Variable (backend)  | Purpose                                       |
| ------------------- | --------------------------------------------- |
| `JWT_SECRET`        | Signs session tokens                          |
| `REDIS_URL`         | Redis connection string                       |
| `RPC_URL`           | Solana RPC (must match the frontend)          |
| `TOKEN_MINT`        | SPL mint used for the gate payment            |
| `TREASURY_WALLET`   | Destination wallet for the gate payment       |
| `TOKEN_DECIMALS`    | Token decimals (default 9)                    |
| `GATE_TOKEN_AMOUNT` | Tokens required to unlock (default 1000)      |

## Notes

- The premium content feed is a generated placeholder (`backend/index.js`,
  `renderPlaceholderVisual`) so the gated flow runs end to end without any
  external dependency.
- After rebuilding the program, re-copy its IDL into
  `frontend/src/idl/token_sale_project.json`.
