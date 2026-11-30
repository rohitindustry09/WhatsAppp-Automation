import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Whatsapp-Automation",
  description: "WhatsApp order management, COD verification and customer support for Shopify stores",
};

// Runs before first paint so the saved theme and sidebar state apply without a flash. Constant string, no user input.
const PRE_PAINT = `(function(){try{var h=document.documentElement,t=localStorage.getItem("wa-theme");var d=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);h.dataset.theme=d?"dark":"light";h.dataset.sidebar=localStorage.getItem("wa-sidebar")==="open"?"open":"collapsed"}catch(e){h.dataset.sidebar="collapsed"}})();`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <script>{PRE_PAINT}</script>
      </head>
      <body className="min-h-full font-sans">{children}</body>
    </html>
  );
}
