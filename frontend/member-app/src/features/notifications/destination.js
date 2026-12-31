export function destination(n, groups, chats) {
  if (n.event_type === "group.invitation_received") return { tab: "invitations" };
  if (n.category === "auth_security") return { tab: "settings" };
  if (!n.group_id && n.resource_type === "conversation" &&
      chats.some(c => c.kind === "direct" && c.id === n.resource_id)) {
    return { tab: "chats", chat: n.resource_id };
  }
  if (!groups.some(g => g.id === n.group_id)) return null;
  if (n.category === "events") return { tab: "events", event: n.resource_id };
  const drawer = ["expenses", "payments", "location"].includes(n.category) ? n.category : null;
  return { tab: "chats", chat: n.group_id, drawer };
}
