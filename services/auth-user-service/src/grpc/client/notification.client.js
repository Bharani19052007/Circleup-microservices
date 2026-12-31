import grpc from "@grpc/grpc-js";
import loader from "@grpc/proto-loader";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

let client;
export function notifyNotificationLifecycle(event) {
    const key = process.env.AUTH_TO_NOTIFICATION_GRPC_KEY;
    if (!/^[a-f0-9]{64}$/i.test(key || "") ||
        Object.entries(process.env).some(([name, value]) =>
            name !== "AUTH_TO_NOTIFICATION_GRPC_KEY" && name.endsWith("_GRPC_KEY") &&
            value.trim().toLowerCase() === key.toLowerCase())) throw Error("Invalid Notification direction");
    if (!client) {
        const proto = fileURLToPath(new URL("./notification.proto", import.meta.url));
        const contract = grpc.loadPackageDefinition(loader.loadSync(proto, { keepCase: true, longs: String }));
        const ca = readFileSync(process.env.NOTIFICATION_GRPC_CA_PATH || "/app/certs/circleup-ca.pem");
        client = new contract.circleup.notification.v1.NotificationService(
            "notification-service:50058", grpc.credentials.createSsl(ca));
    }
    const metadata = new grpc.Metadata();
    metadata.set("x-service-name", "auth-user-service");
    metadata.set("x-service-key", key);
    const request = { ...event, occurred_at: new Date(event.occurred_at).toISOString() };
    return new Promise((resolve, reject) => client.NotifyAccountLifecycle(
        request, metadata, { deadline: Date.now() + 4000 },
        (err, result) => err ? reject(Object.assign(Error("Lifecycle unavailable"), { code: "NOTIFICATION_FAILED" })) : resolve(result)
    ));
}
