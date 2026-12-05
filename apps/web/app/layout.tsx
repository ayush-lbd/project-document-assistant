import "./globals.css";
import type { ReactNode } from "react";
import { Providers } from "./providers";
export const metadata = { title: "Project Document Assistant", description: "Road project document assistant" };
export default function RootLayout({ children }: { children: ReactNode }) { return <html lang="en"><body><Providers>{children}</Providers></body></html>; }
