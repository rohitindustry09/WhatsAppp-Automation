/** Key of the reply sent when a customer messages the store's WhatsApp (not tied to any order). */
export const GREETING_KEY = "chat_greeting";

/**
 * The numbered options are answered by the chatbot (1 product inquiry, 2 price & availability, 3 bulk / wholesale,
 * 4 custom order, 5 order tracking), so keep five numbered lines in that order when editing.
 * {{store_url}} becomes the connected store's real website address.
 */
export const GREETING_TEMPLATE = [
  "👋 Welcome to The Brasstown!",
  "",
  "Thank you for reaching out to us. We specialize in premium quality brass products — home décor, pooja items, utensils, figurines, gifting & custom orders.",
  "",
  "Please let us know how we can help you:",
  "",
  "1️⃣ Product Inquiry",
  "2️⃣ Price & Availability",
  "3️⃣ Bulk / Wholesale Order",
  "4️⃣ Custom Order",
  "5️⃣ Order Tracking",
  "",
  "We'll get back to you shortly! 😊",
  "🌐 {{store_url}}",
].join("\n");

/** Key of the AI assistant. Its "template" holds the store info the assistant is allowed to answer from. */
export const AI_KEY = "chat_ai";

export const AI_KNOWLEDGE_PLACEHOLDER = [
  "Write what the assistant may tell customers: shipping times, return policy, working hours, payment options, contact details.",
  "The assistant answers ONLY from this text. Until you replace this, it will not answer questions by itself.",
].join("\n");

export const DEFAULT_AUTOMATIONS = [
  {
    key: AI_KEY,
    name: "AI assistant",
    enabled: false, // off until the model is downloaded and the store info is written
    delayMinutes: 0,
    codOnly: false,
    template: AI_KNOWLEDGE_PLACEHOLDER,
  },
  {
    key: GREETING_KEY,
    name: "Greeting & menu",
    enabled: true,
    delayMinutes: 0,
    codOnly: false,
    template: GREETING_TEMPLATE,
  },
  {
    key: "order_created",
    name: "Order received",
    enabled: true,
    delayMinutes: 0,
    codOnly: false,
    template:
      "Hi {{name}}! 🙏 We received your order {{order_no}} ({{items}}), total {{total}}.\n\nShipping to:\n{{address}}\n\nThank you for shopping with {{store_name}}.",
  },
  {
    key: "cod_confirm",
    name: "COD confirmation request",
    enabled: true,
    delayMinutes: 0,
    codOnly: true,
    template:
      "Order {{order_no}} is Cash on Delivery ({{total}}). Please confirm so we can ship it today.\n\nReply:\n*CONFIRM* – yes, ship it\n*EDIT* – change my address\n*CANCEL* – cancel the order",
  },
  {
    key: "cod_reminder",
    name: "COD reminder (no reply after 2h)",
    enabled: true,
    delayMinutes: 0, // the worker scheduler already waits 2h before triggering this
    codOnly: true,
    template:
      "Hi {{name}}, we're still waiting to confirm your COD order {{order_no}}. Reply *CONFIRM* to ship it or *CANCEL* to cancel.",
  },
  {
    key: "order_fulfilled",
    name: "Order shipped",
    enabled: true,
    delayMinutes: 0,
    codOnly: false,
    template: "Good news {{name}}! 📦 Order {{order_no}} has shipped.\nTracking: {{tracking_no}}\n{{tracking_url}}",
  },
  {
    // Off until the owner switches it on: it needs a review app (Judge.me) on the store's product pages.
    key: "review_request",
    name: "Review request (days after the order)",
    enabled: false,
    delayMinutes: 7 * 24 * 60,
    codOnly: false,
    template:
      "Hi {{name}}! 🙏 Hope you're enjoying your order from {{store_name}}.\n\nA quick review means a lot to a small shop. ⭐ It takes under a minute:\n{{review_links}}\n\nThank you!",
  },
  {
    // Off until switched on. Only people who already chat with the shop (or ordered) are reminded, once per cart.
    key: "abandoned_cart",
    name: "Abandoned cart reminder (hours after leaving)",
    enabled: false,
    delayMinutes: 60,
    codOnly: false,
    template:
      "Hi {{name}}! 🛒 You left something in your cart at {{store_name}}:\n{{items}}\n\nYour cart is saved. Finish checking out here:\n{{cart_link}}\n\nNeed any help? Just reply to this message.",
  },
  {
    // Off until switched on. Only for products tagged "refill" or "reorder" in Shopify (incense, oil, camphor...).
    key: "reorder_reminder",
    name: "Reorder reminder (days after the order)",
    enabled: false,
    delayMinutes: 30 * 24 * 60,
    codOnly: false,
    template:
      "Hi {{name}}! 🙏 It's been a while since your order from {{store_name}}. Running low? You can reorder here:\n{{reorder_links}}\n\nReply here if you need any help.",
  },
  {
    key: "order_cancelled",
    name: "Order cancelled",
    enabled: true,
    delayMinutes: 0,
    codOnly: false,
    template: "Hi {{name}}, your order {{order_no}} has been cancelled. Reply here if you need any help.",
  },
];
