import "next-auth";
import "next-auth/jwt";
import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session { user: { id: string; role: "admin" | "engineer" | "head_office"; packages: string[] } & DefaultSession["user"] }
  interface User { role: "admin" | "engineer" | "head_office"; packages: string[] }
}

declare module "next-auth/jwt" {
  interface JWT { role?: "admin" | "engineer" | "head_office"; packages?: string[] }
}
