import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Twiggy Genie — Safe MCP Food Ordering",
  description:
    "Order food from any AI assistant over MCP or directly in Twiggy Genie with deterministic allergen, diet, budget, and confirmation guardrails.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
