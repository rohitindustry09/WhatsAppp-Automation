/**
 * Questions about the store's own rules (cash on delivery, payment, delivery time, returns, warranty, discounts, GST
 * invoices, shipping abroad) can only be answered from what the owner has written. When the store info does not
 * mention the topic at all, the assistant must not guess: a small model happily says "Yes, COD is available" about a
 * store that never said so. The question goes to the team instead, and it shows up on the Learning page so the owner
 * can answer it once and have the assistant know it from then on.
 */

interface Topic {
  label: string;
  /** What the customer is asking about */
  asks: RegExp;
  /** What the store info must mention for the assistant to answer it */
  covered: RegExp;
}

const TOPICS: Topic[] = [
  { label: "cash on delivery", asks: /\b(?:cod|cash\s*on\s*delivery)\b/i, covered: /\b(?:cod|cash\s*on\s*delivery)\b/i },
  { label: "payment options", asks: /\b(?:payment|pay\s+(?:by|with|using|online)|upi|emi|net\s*banking|debit|credit\s*card|gpay|paytm|phonepe|wallet)\b/i, covered: /\b(?:payment|upi|emi|card|net\s*banking|prepaid|wallet)\b/i },
    { label: "delivery and shipping", asks: /\b(?:how\s+(?:long|many\s+days)|kitne\s+din|deliver\w*|shipping|ships?|shipped|dispatch\w*|courier|free\s+(?:shipping|delivery))\b/i, covered: /\b(?:deliver\w*|shipping|dispatch\w*|working\s+days|business\s+days|courier)\b/i },
  { label: "returns and refunds", asks: /\b(?:return(?:s|able)?\s*(?:policy)?|refund|exchange|replacement|money\s*back)\b/i, covered: /\b(?:return\w*|refund\w*|exchange\w*|replacement)\b/i },
  { label: "warranty", asks: /\b(?:warranty|guarantee|guaranty)\b/i, covered: /\b(?:warranty|guarantee|guaranty)\b/i },
  { label: "offers and discounts", asks: /\b(?:discount|offer|coupon|promo(?:\s*code)?|sale|cashback|deal)s?\b/i, covered: /\b(?:discount|offer|coupon|promo|sale|cashback)\w*/i },
  { label: "GST and invoices", asks: /\b(?:gst|invoice|tax\s*bill|bill)\b/i, covered: /\b(?:gst|invoice|tax|bill)\b/i },
  { label: "shipping abroad", asks: /\b(?:international|abroad|overseas|outside\s+india|ship\s+to\s+(?:usa|uk|dubai|canada|australia|europe)|worldwide)\b/i, covered: /\b(?:international|abroad|overseas|worldwide|outside\s+india)\b/i },
  { label: "contact details", asks: /\b(?:phone|mobile|contact)\s*(?:number|no\.?|details?)?\b|\bcall\s+(?:you|us)\b|\breach\s+(?:you|us)\b|\bwhatsapp\s+number\b|\be-?mail\b|\bmail\s*id\b/i, covered: /@|\+?\d[\d\s-]{7,}\d|\b(?:phone|call|email|e-?mail|whatsapp)\b/i },
  { label: "the store address", asks: /\b(?:where\s+(?:is|are)\s+(?:your|the)\s+(?:store|shop|office|showroom|outlet)|your\s+(?:store|shop|office|showroom)\s+(?:address|location)|store\s+address|shop\s+address|visit\s+(?:your|the)\s+store|physical\s+store)\b/i, covered: /\b(?:address|located|location|showroom|visit\s+us|store\s+at)\b/i },
  { label: "working hours", asks: /\b(?:working\s+hours|business\s+hours|opening\s+hours|timings?|what\s+time\s+(?:do|are)\s+you\s+(?:open|close)|open\s+on\s+(?:sunday|saturday|holidays?)|(?:are\s+you|is\s+the\s+store)\s+open)\b/i, covered: /\b(?:hours|timings?|am|pm|monday|sunday|open|closed)\b/i },
  { label: "social media", asks: /\b(?:instagram|facebook|youtube|social\s+media|twitter)\b/i, covered: /\b(?:instagram|facebook|youtube|social|twitter)\b/i },
  { label: "bulk and wholesale orders", asks: /\b(?:bulk|wholesale|dealer(?:ship)?|reseller|resell\w*|distribut\w+|corporate\s+gifts?|\d{2,3}\s+(?:\w+\s+)?(?:pieces?|pcs|units?|nos|lamps?|idols?|diyas?|items?|sets?|statues?|murtis?))\b/i, covered: /\b(?:bulk|wholesale|dealer|reseller|distribut\w+)\b/i },
  { label: "customisation and engraving", asks: /\b(?:custom(?:i[sz]e[ds]?|i[sz]ation)?|personali[sz]\w*|engrav\w*|made\s+to\s+order|own\s+design)\b/i, covered: /\b(?:custom\w*|personali[sz]\w*|engrav\w*)\b/i },
];

/** A question about an order already placed is answered from the order itself, not from the store's rules. */
const ABOUT_AN_ORDER = /\b(?:my\s+order|order\s*(?:status|number|id)|track\w*|awb|where\s+is\s+(?:my|the)\s+(?:order|parcel|package))\b|#\s?\d{3,}/i;

/** The store-rule topic a message asks about (whether or not the store info covers it), or null. */
export function policyTopic(message: string): string | null {
  if (ABOUT_AN_ORDER.test(message)) return null;
  return TOPICS.find((t) => t.asks.test(message))?.label ?? null;
}

/** The topic the customer asked about when the store info says nothing on it, or null when it can be answered. */
export function policyGap(message: string, knowledge: string): string | null {
  if (ABOUT_AN_ORDER.test(message)) return null;
  for (const topic of TOPICS) if (topic.asks.test(message) && !topic.covered.test(knowledge)) return topic.label;
  return null;
}
