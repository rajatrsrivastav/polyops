# Factory walkthrough

Before the interview, check the deployed API over HTTPS.

```sh
curl -fsS --max-time 10 https://polyops-api.rajatsrivastav.dev/health
curl -fsS --max-time 10 https://polyops-api.rajatsrivastav.dev/ready
```

Require HTTP 200 and `ok: true` from both. Health alone only proves the process responds. If readiness fails or times out, stop the hosted walkthrough and switch to a rehearsed isolated backend or recorded demo. Neither probe verifies accounts, data or the deployed revision. Only use approved synthetic accounts and obtain permission before signing in or writing.

Reuse the running Expo Go preview on port 8082 if it already points to the intended API. For a new phone preview from the repo root, start Metro on a free LAN port:

```sh
cd mobile
EXPO_NO_DOTENV=1 EXPO_PUBLIC_API_URL=https://polyops-api.rajatsrivastav.dev node ./node_modules/expo/bin/cli start --lan --go --port 8083
```

Use a new SKU and the same buyer order code throughout the walkthrough. Sign in with the synthetic owner and staff accounts on separate devices if available.

1. As admin, create a material grade with zero stock. Receive 10 whole units and record the supplier delivery reference.
2. Place a buyer order for 3 units. The available stock should now read 7. Open the movement history to see the receipt and reservation.
3. As staff, open the order, check its grade and quantity, mark it packed and record dispatch. The available balance stays at 7 because the reservation was recorded at order creation.
4. As admin, place a second order for 2 units, then cancel it. Verify the balance returns from 5 to 7 and that the ledger shows one release.
5. As admin, mark the first dispatched order delivered. Inspect the admin report for the period. The cancelled order is excluded from sales. Staff order details omit prices and buyer phone numbers.

## Three-minute interview script

For local rehearsal only, supply the server configuration and the three password variables below through the shell. Point `DATABASE_URL` at a fresh disposable loopback database named `polyops_demo` without URL parameters. Only proceed with a trusted HTTPS endpoint routed exclusively to this isolated server. Stop if TLS verification or readiness fails. Never bypass certificate warnings. Start the server with the same shell configuration, then start Metro separately using the verified isolated HTTPS origin.

```sh
# Backend terminal, from the repo root
npm run demo:seed && (
  cd server
  BETTER_AUTH_URL="$ISOLATED_HTTPS_ORIGIN" PORT=3000 node --require tsx/cjs src/index.ts
)

# Preview terminal, after checking the isolated HTTPS origin
(
  case "${ISOLATED_HTTPS_ORIGIN:-}" in https://?*) ;; *) exit 1 ;; esac
  curl -fsS --max-time 10 "$ISOLATED_HTTPS_ORIGIN/health" &&
  curl -fsS --max-time 10 "$ISOLATED_HTTPS_ORIGIN/ready" &&
  cd mobile &&
  EXPO_NO_DOTENV=1 EXPO_PUBLIC_API_URL="$ISOLATED_HTTPS_ORIGIN" node ./node_modules/expo/bin/cli start --lan --go --port 8083
)
```

The helper is for a fresh local demo database. Replacing existing demo data requires an explicit `--replace-demo` and erases that fixture; never use it against live data. A hosted service has its own data and deployed code: local seed and uncommitted changes do not update it.

Local accounts: `owner@polyops.example` uses `DEMO_OWNER_PASSWORD`; `packer-one@polyops.example` uses `DEMO_STAFF_ONE_PASSWORD` (or `packer-two@polyops.example` uses `DEMO_STAFF_TWO_PASSWORD`). These are environment variable names, not passwords to print or commit.

- **0:00–0:30 — Owner:** Sign in and show the same-day desk. Explain that the app records stock and orders against an Express/Postgres API.
- **0:30–1:15 — Stock and order:** Create a zero-stock grade, receive 10 units, then create a buyer order for 3. Show the movement ledger: a receipt and a reservation, leaving 7 available. If rehearsed on the demo device, demonstrate a repeated receipt tap and the single movement.
- **1:15–2:00 — Staff:** Open that order as staff. Show that price, phone and admin controls are absent; pack and dispatch it. The reservation has already reduced stock, so dispatch does not reduce it again.
- **2:00–2:35 — Owner:** Mark the dispatched order delivered. Create a second order for 2, cancel it and show the stock release and report excluding the cancelled sale.
- **2:35–3:00 — Brief:** Open the weekly brief and show its generated time and source. If it says Template summary, explain that the app falls back safely rather than claiming a live Gemini result.

Rehearse this on the actual device and network first. An Expo export is a JavaScript bundle, not proof of native runtime, keyboard or local-network behavior. Use HTTPS for credentials; plain HTTP LAN behavior on iOS has not been verified here.
