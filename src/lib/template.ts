export type TemplateVars = Record<string, string | number | null | undefined>;

/** Replaces {{var}} placeholders; unknown variables become an empty string. */
export function renderTemplate(template: string, vars: TemplateVars): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => String(vars[name] ?? ""));
}

export const TEMPLATE_VARIABLES = [
  "name",
  "order_no",
  "items",
  "total",
  "address",
  "tracking_url",
  "tracking_no",
  "store_name",
  "store_url",
  "payment_method",
  "review_link",
  "review_links",
  "cart_link",
  "reorder_links",
] as const;

export interface OrderItem {
  title: string;
  qty: number;
  price: string;
}

export interface Address {
  name?: string;
  address1?: string;
  address2?: string;
  city?: string;
  province?: string;
  zip?: string;
  country?: string;
  phone?: string;
}

export function formatAddress(a: Address | null | undefined): string {
  if (!a) return "";
  return [a.name, a.address1, a.address2, [a.city, a.province].filter(Boolean).join(", "), a.zip, a.country]
    .filter(Boolean)
    .join(", ");
}

export function formatItems(items: OrderItem[]): string {
  return items.map((i) => `${i.qty} x ${i.title}`).join(", ");
}
