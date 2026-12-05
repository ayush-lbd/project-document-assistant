"use client";
import { FormEvent, useState } from "react";
import { signIn } from "next-auth/react";

export default function SignInPage() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    const data = new FormData(event.currentTarget);
    const result = await signIn("credentials", { email: data.get("email"), password: data.get("password"), callbackUrl: "/chat", redirect: false });
    setBusy(false);
    if (result?.error) setError("Email or password was not accepted.");
    else window.location.assign(result?.url ?? "/chat");
  }
  return <main className="mx-auto mt-16 max-w-md rounded-xl border bg-white p-8 shadow-sm"><h1 className="text-2xl font-semibold">Sign in</h1><p className="mt-2 text-sm text-slate-600">Use your project document assistant account.</p><form onSubmit={submit} className="mt-6 space-y-4"><label className="block text-sm">Email<input required name="email" type="email" autoComplete="username" className="mt-1 w-full rounded border px-3 py-2" /></label><label className="block text-sm">Password<input required name="password" type="password" autoComplete="current-password" className="mt-1 w-full rounded border px-3 py-2" /></label>{error && <p role="alert" className="text-sm text-red-700">{error}</p>}<button disabled={busy} className="w-full rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-60">{busy ? "Signing in…" : "Sign in"}</button></form></main>;
}
