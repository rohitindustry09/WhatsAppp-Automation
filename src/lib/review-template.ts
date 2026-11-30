/**
 * The words of a review request, filled in for one customer. Pure (no database), so the page can show the exact
 * message a customer will get while the same code writes the real one on the server.
 */

export interface ReviewVars {
  /** First name */
  name: string;
  fullName: string;
  /** Short product names, newest order first (at most three) */
  products: string[];
  /** The review page of each of those products, same order (a product with no page has none) */
  links: string[];
  orderNo: string;
  storeName: string;
}

export const REVIEW_VARIABLES = [
  { key: "name", hint: "first name" },
  { key: "product", hint: "the product they got" },
  { key: "products", hint: "all their products" },
  { key: "review_link", hint: "review link for that product" },
  { key: "review_links", hint: "a link for each product" },
  { key: "order_no", hint: "order number" },
  { key: "store_name", hint: "your store name" },
] as const;

const list = (items: string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/** Replaces {{variables}}; one that has nothing to say (a product with no review page) leaves no gap behind. */
export function renderReview(template: string, v: ReviewVars): string {
  const values: Record<string, string> = {
    name: v.name || "there",
    full_name: v.fullName || v.name || "there",
    product: v.products[0] ?? "your order",
    products: list(v.products) || "your order",
    review_link: v.links[0] ?? "",
    review_links: v.links.join("\n"),
    order_no: v.orderNo,
    store_name: v.storeName,
  };
  return template
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, key: string) => values[key] ?? "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const DEFAULT_WHATSAPP_REVIEW =
  "Hi {{name}}! 🙏 Thank you for ordering {{product}} from {{store_name}}. We hope you love it!\n\nIf you have a minute, a quick review means a lot to us:\n{{review_links}}\n\nThank you! ⭐";

export const DEFAULT_EMAIL_SUBJECT = "How was your {{product}}?";
export const DEFAULT_EMAIL_BODY =
  "Hi {{name}},\n\nThank you for ordering {{product}} from {{store_name}}. We hope you love it!\n\nIf you have a minute, a quick review means a lot to a small shop like ours:\n{{review_links}}\n\nThank you,\n{{store_name}}";
