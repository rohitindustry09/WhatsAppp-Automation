# Whatsapp-Automation

WhatsApp-first order desk for Shopify: QR-linked WhatsApp, live inbox, automatic order messages, COD confirmation, broadcasts, product sharing and a menu chatbot. Full spec in [docs/PRD.md](docs/PRD.md).

## Run it

```bash
npm run setup     # creates .env with generated secrets + the SQLite database
npm run dev       # dashboard on http://localhost:3000 AND the WhatsApp worker
```

`npm run dev` starts both. The worker stays idle and does not touch WhatsApp until you click **Show QR code** on the Connections page. Once a phone is linked, the worker resumes that session automatically on every restart. (`npm run dev:web` starts the dashboard alone.)

Your dashboard password is `ADMIN_PASSWORD` in `.env`.

1. Open **Connections**, click **Show QR code**, then scan it from WhatsApp → Linked devices. **Cancel** aborts, **Disconnect** unlinks.
2. Paste your Shopify store domain and Admin API token (custom app), then press **Import everything**. It saves every active product and every order in the local database, so replies are instant and never wait on Shopify. It runs in the background with live progress (you can leave the page), and **Sync recent changes** later fetches only what changed. The token needs `read_products`, `read_orders` and `read_all_orders` (without the last one Shopify only returns orders from the past 60 days, and the page warns you). The dashboard is read-only for orders and products: nothing there confirms, cancels or edits them.
3. In Shopify → Settings → Notifications → Webhooks add `orders/create`, `orders/updated`, `orders/cancelled`, `fulfillments/create` pointing at `https://YOUR-APP/api/webhooks/shopify`, and put the signing secret in `SHOPIFY_WEBHOOK_SECRET`. Locally, expose port 3000 with a tunnel (e.g. cloudflared or ngrok).

## Layout

| Path | What |
|---|---|
| `src/app/(app)/*` | Dashboard pages (overview, inbox, orders, automations, broadcasts, contacts, catalogue, connections) |
| `src/app/api/*` | Route handlers; `webhooks/shopify` verifies HMAC and is idempotent |
| `src/lib/*` | Outbox, automations, COD logic, chatbot, Shopify client, crypto |
| `worker/index.mts` | The only process that touches WhatsApp: QR, inbound, outbox sender, COD reminders |
| `prisma/schema.prisma` | Data model |

The web app never talks to WhatsApp directly. It writes messages to an outbox table and the worker sends them, throttled.

## Smoke tests

With the app running as `SHOPIFY_WEBHOOK_SECRET=smoke-secret npx next start -p 3100`:

```bash
npx tsx scripts/smoke.ts       # webhook -> stored order -> queued messages, dedupe, bad signature
npx tsx scripts/smoke-bot.ts   # menu, order lookup, COD confirm, human handoff, STOP
```

The Shopify import has its own smoke test: it runs against a fake Shopify with several pages of products and orders, on a throwaway database (it refuses to run on any other):

```bash
DATABASE_URL=file:./smoke-import.db npx prisma db push
DATABASE_URL=file:./smoke-import.db npx tsx scripts/smoke-import.mts
```

They write test rows into the dev database; delete `dev.db` and run `npm run setup` to reset.

## Test chat

**Automate → Test chat** lets you play a customer without a second phone. You type in a phone-style chat and the **real bot** answers, with your real greeting, store data and (if switched on) the AI. A panel beside it shows what the bot is working with: whether the worker, greeting and AI are on, which store customers see, the chat's current step and the tags your team would get.

- **Nothing reaches WhatsApp.** The test customer's "number" is not a phone number, its replies are shown on the page instead of being sent, and the real outbox excludes it.
- **Nothing shows in your real numbers.** It is hidden from the Inbox, Contacts, broadcasts and the Overview.
- **Start over as a new customer** clears the chat, tags and bot state, so you can run the greeting again.
- **Pretend to be** an existing customer to see their real orders under Order Tracking. This is read-only: nothing is sent to them and nothing about them or their orders changes.

## AI assistant (local, open-source)

The bot can talk to customers like a real assistant instead of a numbered menu. An open-source model (Qwen2.5-3B-Instruct, Apache-2.0, ~2 GB) runs **on this computer** inside the worker with node-llama-cpp. There is no API key and nothing is sent to an outside AI service.

```bash
npm run ai:download   # one-time: downloads worker/models/*.gguf (resumable) and verifies its SHA-256
```

Then switch **Order messages → AI assistant** on and fill in your shipping, returns and contact details. Try it in **Test chat**. Needs about 3 GB of free RAM; a reply takes a few seconds to ~20 s on a CPU. If several `.gguf` files exist, the largest is used.

How it works: plain code looks up the facts (products matching the message; the chatting customer's own orders), the model writes the reply in the customer's language, and a checker approves it before it is sent.

- **Read-only.** Nothing is ever changed, cancelled or refunded. Phone numbers, other customers and your Shopify token never reach the model.
- **Risky topics skip the model.** Refunds, cancellations, complaints, damage, payment and OTP/password talk go straight to a person, as do prompt-injection attempts.
- **Every reply is checked.** Unknown links, phone numbers, emails, prices/numbers not in the facts, and promises of refunds or discounts are blocked. The model gets one rewrite, then a person takes over.
- **Fallback.** Model missing, out of memory, too slow, over the hourly limit or too many people waiting: the numbered menu answers instead, and the dashboard shows why.
- **Honest limit:** a 3B model is far weaker than hosted models. It is good at FAQs, products and order status, weaker on long, vague or Hinglish-heavy questions; unsure cases are handed to your team.
- Tested with a stand-in model: `DATABASE_URL=file:./smoke-assistant.db npx tsx scripts/smoke-assistant.mts` (throwaway database only).

## Know before you deploy

- QR linking uses WhatsApp's unofficial protocol. Numbers can be banned, especially for bulk or unsolicited messages. Message opted-in customers only.
- The worker needs a always-on host (VPS, Railway, Render, Fly). It cannot run on Vercel functions. Persist `worker/auth/` (WhatsApp session) and use Postgres instead of SQLite in production.
- Baileys 7 is a release candidate and its API moves; pin the version.
