import test from "node:test";
import assert from "node:assert/strict";

import {
  OAUTH_NEXT_PATH_KEY,
  OAUTH_META_KEY,
  getAccountAuthInfo,
  sanitizePostLoginPath,
  buildOAuthCallbackUrl,
  mapOAuthErrorMessage,
  initiateGoogleOAuth,
  exchangeGoogleOAuthCallback,
} from "../src/services/supabaseOAuth.js";

function makeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _dump: () => Object.fromEntries(m.entries()),
  };
}

test("sanitizePostLoginPath blocks open redirects and preserves valid relative routes", () => {
  assert.equal(sanitizePostLoginPath("/app"), "/app");
  assert.equal(sanitizePostLoginPath("/join?token=abc"), "/join?token=abc");
  assert.equal(sanitizePostLoginPath("//evil.example/steal"), "/app");
  assert.equal(sanitizePostLoginPath("https://evil.example/steal"), "/app");
  assert.equal(sanitizePostLoginPath("javascript:alert(1)"), "/app");
  assert.equal(sanitizePostLoginPath("/\\evil.example"), "/app");
  assert.equal(buildOAuthCallbackUrl("http://localhost:5173"), "http://localhost:5173/auth/callback");
});

test("initiateGoogleOAuth uses PKCE + select_account and rejects disabled provider or foreign auth origin", async () => {
  const origWindow = globalThis.window;
  const localStorage = makeStorage();
  const sessionStorage = makeStorage();
  const redirected = [];
  globalThis.window = {
    location: { origin: "http://localhost:5173", assign: (u) => redirected.push(u) },
    localStorage,
    sessionStorage,
  };

  try {
    await assert.rejects(
      () => initiateGoogleOAuth({ serverConfig: { googleEnabled: false } }),
      /not enabled/
    );

    let capturedOpts = null;
    await initiateGoogleOAuth({
      serverConfig: {
        googleEnabled: true,
        redirectUrl: "http://localhost:5173/auth/callback",
        supabaseUrl: "https://proj.supabase.co",
        supabasePublishableKey: "pub_key",
      },
      nextPath: "//evil.example",
      createClientFn: () => ({
        auth: {
          async signInWithOAuth(args) {
            capturedOpts = args;
            return { data: { url: "https://proj.supabase.co/auth/v1/authorize?provider=google&code_challenge=xyz" }, error: null };
          },
        },
      }),
      redirectFn: (u) => redirected.push(u),
    });

    assert.equal(capturedOpts.provider, "google");
    assert.equal(capturedOpts.options.redirectTo, "http://localhost:5173/auth/callback");
    assert.equal(capturedOpts.options.queryParams.prompt, "select_account");
    assert.equal(sessionStorage.getItem(OAUTH_NEXT_PATH_KEY), "/app");
    assert.equal(redirected.length, 1);

    await assert.rejects(
      () => initiateGoogleOAuth({
        serverConfig: {
          googleEnabled: true,
          redirectUrl: "http://localhost:5173/auth/callback",
          supabaseUrl: "https://proj.supabase.co",
          supabasePublishableKey: "pub_key",
        },
        createClientFn: () => ({
          auth: {
            async signInWithOAuth() {
              return { data: { url: "https://evil.example/authorize" }, error: null };
            },
          },
        }),
      }),
      /Unexpected OAuth authorization endpoint/
    );
  } finally {
    globalThis.window = origWindow;
  }
});

test("exchangeGoogleOAuthCallback handles success, cancellation, missing code, implicit fragment, and verifier expiry", async () => {
  const origWindow = globalThis.window;
  const localStorage = makeStorage();
  const sessionStorage = makeStorage();
  globalThis.window = { localStorage, sessionStorage };

  try {
    sessionStorage.setItem(OAUTH_NEXT_PATH_KEY, "/join?token=xyz");
    sessionStorage.setItem(
      OAUTH_META_KEY,
      JSON.stringify({ supabaseUrl: "https://proj.supabase.co", supabasePublishableKey: "pub_key" })
    );

    const ok = await exchangeGoogleOAuthCallback({
      search: "?code=pkce_code_123",
      hash: "",
      createClientFn: () => ({
        auth: {
          async exchangeCodeForSession(code) {
            assert.equal(code, "pkce_code_123");
            return {
              data: { session: { access_token: "tok", refresh_token: "ref" }, user: { id: "u1" } },
              error: null,
            };
          },
        },
      }),
    });
    assert.equal(ok.nextPath, "/join?token=xyz");
    assert.equal(ok.session.access_token, "tok");
    assert.equal(sessionStorage.getItem(OAUTH_NEXT_PATH_KEY), null);

    await assert.rejects(
      () => exchangeGoogleOAuthCallback({ search: "?error=access_denied&error_description=User+cancelled" }),
      /cancelled/i
    );
    await assert.rejects(
      () => exchangeGoogleOAuthCallback({ search: "", hash: "#access_token=bad&token_type=bearer" }),
      /Insecure OAuth response format/
    );
    await assert.rejects(
      () => exchangeGoogleOAuthCallback({ search: "" }),
      /Missing OAuth authorization code/
    );
    assert.match(mapOAuthErrorMessage("bad_oauth_state", "code verifier expired"), /expired/i);
  } finally {
    globalThis.window = origWindow;
  }
});

test("getAccountAuthInfo classifies Google-only, email-only, linked, and legacy accounts safely", () => {
  const googleOnly = getAccountAuthInfo(
    { role: "user" },
    { app_metadata: { provider: "google", providers: ["google"] }, identities: [{ provider: "google" }] }
  );
  assert.equal(googleOnly.isGoogleOnly, true);
  assert.equal(googleOnly.hasGoogleLinked, true);
  assert.equal(googleOnly.hasPassword, false);

  const linked = getAccountAuthInfo(
    { auth_providers: ["email", "google"], has_password: true },
    { app_metadata: { providers: ["email", "google"] } }
  );
  assert.equal(linked.isGoogleOnly, false);
  assert.equal(linked.hasGoogleLinked, true);
  assert.equal(linked.hasPassword, true);

  const emailOnly = getAccountAuthInfo(
    { auth_providers: ["email"], has_password: true },
    { app_metadata: { providers: ["email"] } }
  );
  assert.equal(emailOnly.isGoogleOnly, false);
  assert.equal(emailOnly.hasGoogleLinked, false);
  assert.equal(emailOnly.hasPassword, true);

  const explicitNoPw = getAccountAuthInfo(
    { auth_providers: ["google"], has_password: false },
    null
  );
  assert.equal(explicitNoPw.isGoogleOnly, true);

  const legacy = getAccountAuthInfo({ role: "user" }, null);
  assert.equal(legacy.isGoogleOnly, false);
  assert.equal(legacy.hasPassword, true);
});
