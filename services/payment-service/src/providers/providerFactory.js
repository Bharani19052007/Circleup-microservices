import crypto from "node:crypto";
import { createMockSandboxProvider } from "./mockSandbox.provider.js";
import { createRazorpayTestProvider } from "./razorpayTest.provider.js";
import { AppError } from "../utils/errors.js";

export function createProviders(env = process.env) {
    const activeName = (env.PAYMENT_PROVIDER || "mock_sandbox").trim().toLowerCase();
    const map = new Map();

    // Ephemeral fallback ONLY outside production when mock secret isn't explicitly set.
    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";
    const mockSecret = env.PAYMENT_MOCK_WEBHOOK_SECRET?.trim()
        || (isProd ? "" : crypto.createHash("sha256").update("circleup-local-mock-sandbox-only").digest("hex"));

    if (activeName === "mock_sandbox" || mockSecret) {
        map.set("mock_sandbox", createMockSandboxProvider({ webhookSecret: mockSecret }));
    }

    if (activeName === "razorpay_test") {
        map.set("razorpay_test", createRazorpayTestProvider({
            keyId: env.RAZORPAY_TEST_KEY_ID?.trim(),
            keySecret: env.RAZORPAY_TEST_KEY_SECRET?.trim(),
            webhookSecret: env.RAZORPAY_WEBHOOK_SECRET?.trim()
        }));
    }

    if (!map.has(activeName)) {
        throw new AppError(500, "UNSUPPORTED_PAYMENT_PROVIDER", `Unsupported PAYMENT_PROVIDER: ${activeName}`);
    }

    return {
        activeName,
        getActive: () => map.get(activeName),
        getByName: (name) => map.get(String(name || "").trim().toLowerCase()) || null
    };
}
