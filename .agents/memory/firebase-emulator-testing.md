---
name: Local Firebase emulator testing
description: Runtime and port constraints for isolated Auth, Firestore, and Storage checks in this workspace
---
Use JDK 21 for the current Firebase Emulator Suite CLI. The default Java Tools module supplied Java 19, and ports 8080 and 18080 are occupied in this Replit workspace; keep emulator services on the dedicated 28xxx/29xxx ports in the test runner. Signed-in admin browser tests also need a local API server with emulator hosts configured and a test proxy from the Vite server to that API; the standalone Vite process does not route `/api` by itself.

**Why:** Real admin editor checks must use local Auth, Firestore, and Storage data without writing to production. Replit's preview routing sends `/api` to the API artifact, but direct local Vite tests do not have that routing.

**How to apply:** Use the emulator test runner's temporary root config and dedicated ports; start both services, proxy only within the local test environment, and never point emulator checks at the production Firebase project.
