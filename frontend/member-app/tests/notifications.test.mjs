import test from "node:test";
import assert from "node:assert/strict";
import { destination } from "../src/features/notifications/destination.js";
import { unbindDevice } from "../src/features/notifications/unbind.js";

test("logout revokes only the registered device and preserves failed removal for retry", async () => {
  const storage = new Map([["circleup.push.a","first"],["circleup.push.b","other"]]);
  const opts = {base:"https://fixture.invalid", userId:"a", token:"fixture",
    storage:{getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)},
    request:async () => ({status:503})};
  assert.equal(await unbindDevice(opts), false);
  assert.equal(storage.size, 2);
  let calls=0;
  opts.worker={getRegistration:async()=>({scope:"https://fixture.invalid/notification-device/",
    pushManager:{getSubscription:async()=>({unsubscribe:async()=>{calls++;}})}})};
  opts.request=async (url,init)=>{
    assert(url.endsWith("/subscriptions/first"));
    assert.equal(init.method,"DELETE");
    return {ok:true};
  };
  assert(await unbindDevice(opts));
  assert.equal(calls,1);
  assert.deepEqual([...storage.keys()],["circleup.push.b"]);
});

test("removed group and unknown conversations have no destination", () => {
  assert.equal(destination({group_id:"removed",category:"expenses"}, [], []), null);
  assert.equal(destination({resource_type:"conversation",resource_id:"other"}, [], []), null);
});
test("route only through known drawers and authorized conversations", () => {
  for (const category of ["expenses","payments","location"]) {
    assert.equal(destination({group_id:"g",category}, [{id:"g"}], []).drawer, category);
  }
  assert.equal(destination({resource_type:"conversation",resource_id:"d"}, [], [{kind:"direct",id:"d"}]).chat, "d");
  assert.equal(destination({category:"events",resource_id:"e",group_id:"g"}, [{id:"g"}], []).event, "e");
});
