# PolyOps for iOS and Android

Factory administrators and dispatch staff use PolyOps to track materials, reserve stock for business buyers and dispatch orders. The app runs on Expo SDK 58 with Expo Router. The app connects to the shared Express API using a Better Auth bearer session.

## Run locally

1. For an isolated rehearsal, start the API with the disposable database and a trusted HTTPS endpoint reachable from the device. See the [factory walkthrough](../docs/demo.md).
2. Set `EXPO_PUBLIC_API_URL` to that HTTPS origin. Without an override, the app uses the deployed PolyOps API.
3. From this directory, run `EXPO_NO_DOTENV=1 node ./node_modules/expo/bin/cli start --go --lan` and open the project in Expo Go. The phone needs a route to both Metro and the API.
4. Sign in with a provisioned synthetic account. See the [root README](../README.md) for the demo seed and password variable names.

## Workflows

- **Admin:** Create, edit and archive materials, receive stock, review movements, create buyer orders, update dispatch, cancel eligible orders, view 7- and 30-day reports and prepare the weekly brief.
- **Staff:** Find materials, receive stock, review movements, pack and dispatch the day's buyer orders. Admin screens require the owner role, and the API independently enforces privileges.

Receipts and new orders reuse an idempotency key when the same request is retried from its screen. Stock uses whole units, and receipts can include a supplier or lot reference as free text.

## Checks

From the repo root run `npm --prefix mobile run check`. From `mobile/`, run `npx expo export --platform android` or `npx expo export --platform ios` to check Metro bundling. Test sign-in, order placement, stock receipt and dispatch on a physical phone before rollout.
