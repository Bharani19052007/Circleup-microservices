// Only revoke this user's registered device. Logout must also work without network.
export async function unbindDevice({base, userId, token, storage, worker, request}) {
  if (!base || !userId || !token) return true;
  const key = "circleup.push." + userId;
  const id = storage.getItem(key);
  if (!id) return true;
  const stopBrowser = async () => {
    const registration = await worker?.getRegistration("/notification-device/");
    if (!registration || new URL(registration.scope).pathname !== "/notification-device/") return;
    const sub = await registration.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  };
  const revoke = async () => {
    const res = await request(base + "/notifications/subscriptions/" + encodeURIComponent(id), {
      method: "DELETE", headers: {Authorization:"Bearer " + token}, signal:AbortSignal.timeout(2500),
    });
    if (!res.ok && res.status !== 404) throw Error("Removal incomplete");
    storage.removeItem(key);
  };
  const results = await Promise.allSettled([stopBrowser(), revoke()]);
  return results.every(r => r.status === "fulfilled");
}
