/**
 * Is a message about the store at all? Words that belong to shopping here (products, prices, delivery, orders, the
 * store itself, the things this store sells). A message with none of them, that also finds no product, is not for the
 * assistant to answer ("what is the capital of France?", "tell me a joke"): it gets a kind redirect instead.
 */
const STORE_WORDS = new RegExp(
  String.raw`\b(?:price|prices|pricing|cost|costs|rate|rates|daam|kitna|kitne|buy|buying|purchase|order|orders|pay|payment|cod|delivery|deliver|delivered|ship|shipping|shipped|dispatch|return|returns|refund|exchange|replacement|warranty|guarantee|discount|offer|offers|coupon|sale|stock|available|availability|product|products|item|items|collection|collections|catalog\w*|gift|gifts|gifting|size|sizes|weight|dimension|dimensions|height|width|depth|material|colou?r|finish|sell|sells|selling|made|brass|bronze|copper|silver|gold|aluminium|idol|idols|murti|statue|statues|vigraha|diya|diyas|deepam|lamp|lamps|pooja|puja|thali|kalash|havan|aarti|ganesh\w*|ganpati|lakshmi|laxmi|shiv\w*|hanuman|krishna|radha|durga|vishnu|saraswati|buddha|decor|temple|mandir|store|shop|website|site|address|location|phone|mobile|number|email|mail|contact|call|hours|timing|timings|open|closed|owner|company|brand|instagram|facebook|youtube|social|whatsapp|track|tracking|parcel|package|courier|invoice|gst|bill|bulk|wholesale|custom\w*|engrav\w*|checkout|cart|link|arrivals?|best\s*sellers?|festival|diwali|housewarming|wedding|anniversary|birthday|chahiye|dikhao|dikha|status|reach|support|service|team|staff|enquiry|inquiry|query|help|helpline|complaint|feedback|review|reviews|rating|authentic|genuine|original|quality|pure|handmade|handcrafted|inch|inches|cm|kg)\b`,
  "i",
);

export const aboutTheStore = (message: string): boolean => STORE_WORDS.test(message) || /https?:\/\//i.test(message) || /#\s?\d{3,}/.test(message);

/** Writes ₹11239 as ₹11,239 and ₹206669 as ₹2,06,669 (the way prices are written in India). */
export function indianPrices(text: string): string {
  return text.replace(/₹\s?(\d{4,})(\.\d+)?/g, (_m, whole: string, fraction: string | undefined) => {
    const last3 = whole.slice(-3);
    const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    return `₹${rest},${last3}${fraction ?? ""}`;
  });
}
