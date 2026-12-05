import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { getDb } from "@assistant/core/src/db";

const credentialsSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) });

export const authOptions: NextAuthOptions = {
  session: { strategy: "jwt" },
  providers: [CredentialsProvider({
    name: "Email and password",
    credentials: { email: { label: "Email", type: "email" }, password: { label: "Password", type: "password" } },
    async authorize(raw) {
      const parsed = credentialsSchema.safeParse(raw);
      if (!parsed.success) return null;
      const user = await (await getDb()).collection("users").findOne({ email: parsed.data.email.toLowerCase() });
      if (!user || typeof user.passwordHash !== "string" || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) return null;
      return { id: String(user._id), email: String(user.email), name: String(user.email), role: user.role, packages: user.packages ?? [] } as never;
    },
  })],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        const claims = user as typeof user & { role?: string; packages?: string[] };
        token.role = claims.role;
        token.packages = claims.packages ?? [];
        token.sub = claims.id;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.sub ?? "";
        session.user.role = token.role as "admin" | "engineer" | "head_office";
        session.user.packages = (token.packages as string[]) ?? [];
      }
      return session;
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};
