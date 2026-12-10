"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Fuel } from "lucide-react";
import { API_URL } from "@/lib/config";
import { customerApi, ApiError } from "@/lib/api";
import { saveCustomerSession } from "@/lib/customerAuth";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export default function CustomerLoginPage() {
  const router = useRouter();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("error")) {
      // Read an external OAuth result without displaying provider-supplied text.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setError("Google sign-in could not complete. Use the Gmail address registered with the station. For first-time linking, ask the station to set your customer password.");
    }
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const { token, customer } = await customerApi.login(login, password);
      saveCustomerSession({ token, customerCode: customer.code, name: customer.name });
      router.push("/customer/reports");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-bg px-4">
      <div className="pointer-events-none absolute -left-32 -top-32 h-96 w-96 rounded-full bg-primary/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 -right-32 h-96 w-96 rounded-full bg-secondary/20 blur-3xl" />

      <form
        onSubmit={handleSubmit}
        className="relative w-full max-w-sm rounded-2xl border border-border bg-card p-8 shadow-xl"
      >
        <div className="mb-6 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary text-white">
            <Fuel size={22} />
          </span>
          <div>
            <h1 className="font-heading text-xl font-semibold text-fg">PetroPro</h1>
            <p className="text-xs text-fg-muted">Customer Portal</p>
          </div>
        </div>

        <p className="mb-4 text-sm text-fg-muted">View your purchases, credit statement and payments online.</p>
        <label htmlFor="customer-login" className="mb-1 block text-sm font-medium text-fg-muted">Customer code or email</label>
        <Input
          id="customer-login"
          type="text"
          className="mb-4"
          value={login}
          onChange={(e) => setLogin(e.target.value)}
          autoComplete="username"
          autoCapitalize="characters"
          spellCheck={false}
          required
        />

        <label htmlFor="customer-password" className="mb-1 block text-sm font-medium text-fg-muted">Password</label>
        <Input
          id="customer-password"
          type="password"
          className="mb-6"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />

        {error && <p className="mb-4 text-sm text-error">{error}</p>}

        <Button type="submit" disabled={loading} className="w-full">
          {loading ? "Signing in..." : "Sign in"}
        </Button>

        <a href={`${API_URL}/auth/google/customer`} className="mt-4 flex min-h-10 items-center justify-center rounded-lg border border-border px-4 py-2 text-sm font-medium text-fg hover:bg-card-hover">Continue with Google</a>
        <p className="mt-2 text-center text-xs text-fg-muted">Google works if the station has your Gmail address. Confirm your PetroPro customer password once to link your account.</p>
        <p className="mt-4 text-center text-xs text-fg-muted">
          Don&apos;t have a password yet? Ask the station to set one up for you.
        </p>
      </form>
    </div>
  );
}
