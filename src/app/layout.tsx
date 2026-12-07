import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Fetch-Agent — Autonomous Sandbox File & Archive Agent",
  description:
    "Scan pages or paste up to 2,000 multi-part RAR/7z archives and torrents, execute resumable multi-cycle downloads in E2B sandboxes with automatic pause/resume beyond 1 hour, and relay 100GB+ sets directly to cloud storage.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`dark ${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="bg-[#09090b] font-sans text-zinc-100 antialiased selection:bg-emerald-500/30 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}
