# PRD — Whatsapp-Automation
**WhatsApp-first order management, COD verification & customer support for Shopify stores**

Version 1.0 · 2026-10-31 · Owner: The Brass Town

---

## 1. Problem

Online stores in India (and similar COD-heavy markets) lose money at three points:

1. **COD orders that never get delivered.** Fake, mistaken or "changed my mind" orders cause RTO (return-to-origin), costing shipping both ways plus lost inventory time.
2. **Slow, manual customer support.** "Where is my order?" dominates support volume. Staff copy order details from Shopify into WhatsApp by hand.
3. **No proactive communication.** Customers hear nothing between order and delivery, so they message, cancel or dispute.

Shopify's own notifications are email/SMS-centric. WhatsApp is where the customer actually responds.

## 2. Vision

One dashboard where a store owner connects WhatsApp (QR) and Shopify, and then **every order, confirmation, shipping update, support question and broadcast** flows through WhatsApp, mostly automated, with a human inbox for the exceptions.

## 3. Goals and success metrics

| Goal | Metric | Target (90 days after launch) |
|---|---|---|
| Cut COD RTO | RTO % of COD orders | −25% relative |
| Faster confirmation | Median time order → COD confirmed | < 15 min |
| Deflect support | % of "order status" queries resolved by bot | > 70% |
| Recover revenue | Abandoned-cart / unconfirmed order recovery | +5% of orders |
| Reliability | Order-created → message sent latency (p95) | < 30 s |
| Safety | WhatsApp number bans per 100 connected accounts / month | < 1 |

**Non-goals (v1):** multi-channel (Instagram, SMS), non-Shopify stores, voice calls, full CRM/helpdesk replacement, payments collection inside WhatsApp (v2).

## 4. Users and roles

- **Owner / Admin** — connects accounts, controls automations, sees analytics, manages team.
- **Agent (support)** — works the shared inbox, replies, tags, resolves.
- **Marketer** — builds templates, segments and broadcasts.
- **Customer (end user)** — only interacts via WhatsApp.

Roles: `OWNER`, `ADMIN`, `AGENT`, `MARKETER` with per-feature permissions.

## 5. Key user journeys

**J1. Onboarding (target < 5 min).** Sign up → create workspace → scan WhatsApp QR → connect Shopify (OAuth or custom-app token) → import last 60 days of customers/orders → pick default automations → send test message to self.

**J2. New COD order.** Shopify webhook → order stored → template "Order received + address" sent → buttons *Confirm / Change address / Cancel* → reply updates Shopify tags (`cod-confirmed`, `cod-cancelled`) and order note → unconfirmed after N hours triggers reminder, then flags for agent.

**J3. Customer asks about order.** Customer sends "hi" → bot greets, shows menu (*Track order · Return/Exchange · Talk to human · Products · Offers*) → *Track order* looks up orders by the sender's phone number → replies with status, tracking link, ETA.

**J4. Broadcast.** Marketer picks a segment or selects specific numbers → chooses/writes template with variables → previews → schedules → sends with throttling → sees delivered/read/replied/revenue.

**J5. Share products in chat.** Agent (or bot) searches Shopify catalog inside the chat → sends product card (image, title, price, link, optional Buy button) → order attribution tracked.

**J6. Human takeover.** Bot cannot resolve / user says "agent" → conversation flagged, assigned, bot paused for that thread → agent resolves → bot resumes.

## 6. Functional requirements

Priority: **P0** = MVP, **P1** = fast follow, **P2** = later.

### 6.1 WhatsApp connection (P0)
- Connect via **QR code** scan (multi-device protocol). Show live status: *Waiting for scan / Connected / Reconnecting / Logged out*.
- Persist session credentials encrypted; auto-reconnect; alert owner on logout.
- Support multiple numbers per workspace (P1).
- Show account info (name, number, profile picture, connection health).
- Optional later path: **WhatsApp Cloud API (official)** behind the same provider interface (P1) — required for high-volume or compliance-sensitive stores.

### 6.2 Inbox and chats (P0)
- Real-time list of conversations, unread counts, search, filters (unread, assigned to me, tag, bot-handled, needs human).
- Chat view: text, images, documents, voice notes, location, reactions, delivery ticks (sent/delivered/read).
- Right-hand **customer panel**: name, phone, Shopify orders (status, items, address, tracking), lifetime value, tags, notes, COD risk score.
- Reply box with quick replies (canned responses with `/` shortcuts), emoji, attachments, product picker, order picker.
- Assign / transfer to agent, internal notes, tags, mark resolved, snooze.
- Contact auto-created and linked to Shopify customer by phone (normalized E.164).

### 6.3 Shopify integration (P0)
- Connect store (OAuth app install; custom-app Admin API token as fallback). Encrypted token storage.
- Register webhooks: `orders/create`, `orders/updated`, `orders/cancelled`, `orders/fulfilled`, `fulfillments/create|update`, `refunds/create`, `customers/create|update`, `checkouts/create` (abandoned), `products/update`, plus mandatory GDPR webhooks.
- Verify webhook HMAC; idempotent processing keyed by Shopify webhook ID.
- Initial and periodic backfill sync (orders, customers, products); reconcile job to catch missed webhooks.
- Write-back: order tags, notes, cancel order, update shipping address, mark COD confirmed.
- Order dashboard inside our app: list, filter by status/payment/COD-confirmation, order detail with timeline of every message sent.

### 6.4 Automated order messages (P0)
Each automation has: **on/off toggle**, editable message template with variables, delay, quiet hours, conditions (COD only / prepaid only / order value / tags / country), and a log.

| Trigger | Default message |
|---|---|
| Order created | "Hi {{name}}, we received order {{order_no}} for {{items}}. Shipping to: {{address}}. Total {{total}}." (+ COD confirm buttons if COD) |
| COD confirmation reminder | After 2h / 12h with no reply |
| Address change confirmed | Echo new address |
| Order packed / fulfilled | Tracking number + link |
| Out for delivery | From courier webhook (P1) |
| Delivered | Thanks + review request (delayed 2 days) |
| Order cancelled / refunded | Acknowledgement |
| Abandoned checkout (P1) | Cart link, 30 min and 24 h |
| NDR (delivery failed) (P1) | Ask for reattempt/new address |

- Global master switch plus per-automation switches.
- Variables: `{{name}} {{order_no}} {{items}} {{total}} {{address}} {{tracking_url}} {{store_name}} {{payment_method}}`.
- Message preview with real order data before enabling.
- De-duplication (never send same automation twice for the same order/event).

### 6.5 COD verification and fraud reduction (P0/P1)
- **Confirmation flow** (P0): buttons *Confirm order / Edit address / Cancel*. Result written back to Shopify (tag + note).
- **Auto-actions**: confirmed → tag `cod-confirmed`, optionally release fulfillment hold; cancelled → cancel in Shopify; no reply after X hours → reminder, then tag `cod-unverified` and surface to agents.
- **Risk score** (P1): based on repeat RTO history by phone/pincode, order value, new customer, odd hours, invalid number (not on WhatsApp), address quality. Show badge, allow rules ("high risk → require prepayment link").
- **Prepaid nudge** (P1): offer discount/payment link to convert COD → prepaid.
- **Phone verification**: check number is on WhatsApp at order time; flag if not.
- **Pincode serviceability / blocklist** (P1) and customer blocklist.
- Dashboard: confirmation rate, time-to-confirm, saved RTO estimate.

### 6.6 Bulk messaging / broadcasts (P0)
- Audience: select individual contacts (checkbox list with search), upload CSV, or dynamic **segments** (tag, order count, last order date, city, COD vs prepaid, abandoned checkout, product purchased).
- Message: text + image/document, variables, preview, test send.
- **Throttling** with randomized delays and daily caps per number (anti-ban), pause/resume/cancel, schedule.
- Opt-out handling: "STOP" keyword auto-unsubscribes; unsubscribed contacts excluded.
- Report per campaign: queued, sent, delivered, read, replied, failed, opted-out, attributed orders/revenue.
- Warm-up guidance for new numbers (limits ramp).

### 6.7 Product sharing and catalog in chat (P0/P1)
- Searchable synced product list (title, SKU, price, stock, images, variants).
- Send product card (image + title + price + link) from inbox or via bot.
- Customer can type "show products / catalog" → bot shows collections as list → products as cards.
- Product-link click and order attribution via UTM + discount code (P1).
- Out-of-stock awareness (don't send OOS items; back-in-stock alerts P2).
- Editable product message template.

### 6.8 AI chatbot and menu flows (P0 menu, P1 AI)
- **Greeting flow**: on first message (or after 24 h idle) → "Hi! How can I help you?" + menu (buttons/list): *Track my order · Return/Exchange · Product help · Offers · Talk to a human*.
- **Order lookup by phone**: matches sender number → list of recent orders → choose one → status, items, address, tracking, ETA. If no match, ask for order number + verify via email/pincode.
- **Visual flow builder** (P1): nodes = message, menu, condition, API call (Shopify), AI answer, handoff, delay, tag; triggers by keyword or event.
- **AI assistant** (P1): LLM answers FAQ/policy/product questions grounded in the store's knowledge base (policies, shipping, FAQs, product data); never invents order data (order facts come from Shopify only); confidence threshold → handoff; guardrails against discount promises, refunds and PII leakage; languages: English, Hindi, Hinglish, auto-detect.
- Bot on/off per conversation and globally; business hours; away message.
- Escalation keywords ("agent", "human", "complaint") and sentiment-triggered handoff.
- Conversation memory per contact, transcript logged.

### 6.9 Returns, exchanges and support extras (P1/P2)
- Return/exchange request flow collecting order, item, reason, photos → creates ticket + Shopify note.
- Review/feedback request with 1–5 rating buttons; low scores alert agents (P1).
- Ticket-style statuses over conversations: open / pending / resolved; SLA timers (P2).
- Customer satisfaction (CSAT) after resolution (P2).

### 6.10 Analytics and reporting (P1)
- Overview: orders, messages sent/received, response time, first-response time, bot-resolution rate.
- COD funnel: placed → messaged → confirmed / cancelled / no-reply → delivered / RTO.
- Campaign performance and revenue attribution.
- Agent performance (volume, response time, CSAT).
- Exports (CSV).

### 6.11 Contacts / CRM-lite (P0)
- Unified contact (phone, name, email, Shopify customer ID, tags, notes, opt-in status, source, LTV, order count, RTO count).
- Import/export CSV, merge duplicates, blocklist.
- Consent tracking (opt-in source and timestamp) — required for broadcasts.

### 6.12 Team, settings and admin (P0/P1)
- Email + password / Google sign-in; workspace; invite agents with roles.
- Business hours, away message, default country code, timezone, language.
- Notification settings (new human-needed chat, WhatsApp disconnected, failed sends).
- Audit log of settings and automation changes (P1).
- API keys and outbound webhooks (P2).

## 7. Non-functional requirements

- **Reliability**: queue-backed sending with retries/backoff and dead-letter; at-least-once webhooks with idempotency; reconnect logic for WhatsApp sockets.
- **Performance**: inbox loads < 1.5 s; real-time message latency < 1 s from socket to UI; p95 order-to-message < 30 s.
- **Scale target (v1)**: 50 workspaces, 100k contacts, 10k messages/day each.
- **Security**: encrypt secrets/tokens/WhatsApp creds at rest (AES-256-GCM, key from env/KMS); HMAC verification on webhooks; tenant isolation on every query; rate limiting; CSRF protection; input validation (zod); least-privilege Shopify scopes; audit logs; no secrets in client bundles.
- **Privacy & compliance**: Shopify mandatory GDPR webhooks, data deletion on request, data-retention settings, consent for marketing messages, opt-out honored automatically, PII minimization in logs/AI prompts.
- **Observability**: structured logs, error tracking, queue dashboards, health endpoints, connection-status alerts.
- **Accessibility/UX**: responsive (mobile inbox for agents), keyboard shortcuts, dark mode, WCAG AA contrast.
- **Localization**: English first; templates in Hindi/Hinglish; RTL not required v1.

## 8. Platform risks and mitigations (important)

| Risk | Detail | Mitigation |
|---|---|---|
| **QR-based WhatsApp is unofficial** | It uses the WhatsApp Web protocol (e.g., Baileys). It violates WhatsApp ToS for business automation; numbers can be **banned**, especially with bulk/cold messaging. | Throttle and randomize; only message opted-in customers; daily caps; warm-up; encourage a dedicated number; clear in-app disclosure; build the provider interface so **WhatsApp Cloud API** is a drop-in for serious volume. |
| **Hosting model** | Persistent WebSocket sessions cannot run on serverless (Vercel functions). | Split into **Next.js web app** + **long-running WhatsApp worker** (VPS / Railway / Render / Fly) sharing DB and queue. |
| **Session fragility** | Protocol changes break the library; sessions get logged out. | Pin versions, health checks, auto-reconnect, owner alerts, easy re-scan. |
| **Cloud API template rules** | Business-initiated messages outside 24 h window need approved templates and cost per conversation. | Template manager + approval status in app when Cloud API provider is used. |
| **Shopify rate limits / scopes** | GraphQL cost limits; protected customer data approval for public apps. | Use webhooks over polling, backoff, custom-app install for own store first. |
| **AI hallucination** | Wrong order info harms trust. | Order facts only from Shopify; AI restricted to knowledge base; handoff on low confidence. |

## 9. Technical architecture

```
                 ┌──────────────────────────┐
 Browser ───────▶│  Next.js (App Router)    │◀──── Shopify webhooks / OAuth
 (dashboard)     │  UI · API routes · SSE   │
                 └───────┬──────────────────┘
                         │ Prisma
                 ┌───────▼──────────┐        ┌────────────────────────┐
                 │ DB (SQLite dev / │◀──────▶│ WhatsApp Worker (Node) │──▶ WhatsApp
                 │ Postgres prod)   │        │ Baileys socket(s)      │    (QR session)
                 └───────▲──────────┘        │ Outbox sender · Jobs   │
                         │                   │ Automation engine      │
                 Queue / outbox table ◀──────┤ Bot/flow engine · AI   │
                                             └────────────────────────┘
```

- **Web app**: Next.js 15+ App Router, TypeScript, Tailwind, server actions/route handlers, SSE for live inbox updates.
- **Worker**: separate Node process (`/worker`), owns WhatsApp sockets; reads `Outbox` rows to send; writes inbound messages; emits events. Deployed on a persistent host.
- **Database**: Prisma. SQLite for local dev, **Postgres** in production. Tables below.
- **Queue**: DB-backed outbox + scheduled jobs for v1 (simple, transactional); migrate to BullMQ/Redis at scale (P1).
- **Provider abstraction**: `MessagingProvider` interface (`sendText`, `sendMedia`, `sendButtons`, `onMessage`, `onStatus`) with `BaileysProvider` now and `CloudApiProvider` later.
- **AI**: Claude API with tool-calling (order lookup, product search, handoff) and a retrieval step over the store knowledge base.
- **Auth**: Auth.js (credentials + Google) with workspace-scoped sessions.

### Core data model
`Workspace, User, Membership, WhatsAppAccount (status, encrypted creds), Contact, Conversation, Message (direction, type, status, waId, mediaUrl), ShopifyStore (domain, encrypted token, scopes), Product, Variant, Order (financial/fulfillment status, payment gateway, isCOD, codStatus, address JSON, tracking), OrderEvent, Automation (key, enabled, template, delay, conditions), AutomationLog, Template, Campaign, CampaignRecipient, Segment, BotFlow, BotSession, KnowledgeDoc, Tag, Note, QuickReply, AuditLog, WebhookEvent (idempotency).`

### Key API surface
- `POST /api/webhooks/shopify` — verified, idempotent, enqueues work.
- `GET /api/whatsapp/qr` (SSE) — streams QR + status; `POST /api/whatsapp/logout`.
- `GET /api/inbox/stream` (SSE) — live conversations/messages.
- `POST /api/messages/send`, `POST /api/campaigns`, `POST /api/campaigns/:id/start|pause`.
- `GET/PUT /api/automations/:key` — toggle & edit.
- `POST /api/shopify/sync`, `POST /api/orders/:id/cod/(confirm|cancel)`.

## 10. Information architecture (screens)

1. **Onboarding wizard** — QR → Shopify → automations → test.
2. **Dashboard** — today's orders, COD confirmation rate, open chats, WhatsApp health.
3. **Inbox** — list · chat · customer panel.
4. **Orders** — table, filters, detail + message timeline, COD actions.
5. **Automations** — cards with toggles, editor with preview, logs.
6. **Broadcasts** — campaigns list, composer (audience picker with checkboxes), report.
7. **Contacts & Segments**.
8. **Catalog** — synced products, send-to-chat.
9. **Chatbot** — menu/flow builder, knowledge base, AI settings, test console.
10. **Analytics**.
11. **Integrations** — WhatsApp (QR/status), Shopify (connect/sync), Cloud API (later).
12. **Settings** — team, hours, templates, compliance, billing (P2).

## 11. Release plan

**Phase 0 — Foundation (week 1):** repo, Next.js app, Prisma schema, auth stub, UI shell, worker skeleton with QR connect, provider interface.

**Phase 1 — MVP (weeks 2–4):** QR connect + live inbox · Shopify connect + webhooks + backfill · order-created / fulfilled / cancelled automations with toggles · COD confirm flow with Shopify write-back · menu bot with order lookup by phone · bulk send with number selection, throttling, opt-out · product send in chat.

**Phase 2 — Conversion (weeks 5–8):** abandoned checkout, reminders, risk score, prepaid nudge, flow builder, AI assistant with knowledge base, returns flow, analytics, CSV import/export.

**Phase 3 — Scale (weeks 9–12):** WhatsApp Cloud API provider + template manager, Redis queue, multi-number, courier integrations (Shiprocket/Delhivery) for tracking events and NDR, roles/audit, billing, public Shopify app listing.

## 12. Acceptance criteria (MVP)

- Scanning the QR shows *Connected* within 10 s; status survives worker restart without re-scan.
- A test Shopify COD order produces a WhatsApp message with items and shipping address within 30 s, once only.
- Replying *Confirm* tags the order `cod-confirmed` in Shopify within 10 s; *Cancel* cancels it.
- Toggling an automation off stops new sends immediately; toggling on resumes for new orders only.
- Texting "hi" triggers the greeting menu; *Track order* returns the correct orders for the sender's phone; unknown number prompts for order number.
- A broadcast to 20 hand-selected numbers sends throttled, respects opt-outs, and reports sent/delivered/read.
- Sending a product card from the inbox delivers image, price, and link.
- Webhook with invalid HMAC is rejected (401); duplicate webhook ID is ignored.
- No secret or token appears in client bundles, logs, or API responses.

## 13. Additional features worth including (beyond the brief)

- **Shared inbox essentials:** assignment, internal notes, canned replies, tags, snooze, business hours, away messages.
- **Ratings & reviews:** post-delivery review request with deep link.
- **Back-in-stock / restock alerts**, **price-drop alerts** (P2).
- **Loyalty & re-order nudges:** "time to reorder" by product consumption cycle (P2).
- **Delivery slot / reschedule** via buttons for NDR (P1).
- **Pincode checker** in chat ("Can you deliver to 560001?") (P1).
- **Click-to-WhatsApp** storefront widget + QR on packaging (P1).
- **Order edits by chat:** change address/size/quantity before dispatch (P1).
- **Payment links** for prepaid conversion (Razorpay/Stripe/Shopify checkout) (P2).
- **Fraud blocklist sharing** across the workspace's stores (P2).
- **Multi-store** per workspace (P2).
- **Role-based activity audit & data export** for compliance.

## 14. Open questions

1. Launch with **QR (Baileys)** only, or ship Cloud API in parallel for compliance-minded stores?
2. Which couriers should be integrated first for tracking/NDR (Shiprocket, Delhivery, Blue Dart, other)?
3. Single-store internal tool for The Brass Town first, or multi-tenant SaaS from day one? (This PRD assumes multi-tenant-ready schema, single-workspace UX in v1.)
4. Which payment gateway for prepaid conversion links?
5. Languages required for bot replies at launch?
6. Hosting preference for the worker (VPS, Railway, Render, Fly)?
