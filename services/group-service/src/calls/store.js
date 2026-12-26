import db from "../config/supabase.js";
import { findGroupMembership } from "../grpc/group.grpc.repository.js";
import { CallError } from "./service.js";

async function result(query) {
    const { data, error } = await query;
    if (error?.code === "23505") throw new CallError(409, "Call already in progress");
    if (error?.code === "CU403") throw new CallError(403, "Call access denied");
    if (error?.code === "CU409") throw new CallError(409, "Call inactive");
    if (error) throw error;
    return data;
}
const sessions = () => db.from("call_sessions");
const participants = () => db.from("call_participants");

async function pages(query) {
    const rows = [];
    let last;
    for (;;) {
        const page = await result(query(last));
        if (!page.length) return rows;
        rows.push(...page);
        last = page.at(-1);
        if (page.length < 100) return rows;
    }
}

export const store = {
    member: findGroupMembership,
    async flags(group) {
        const flags = await result(db.from("group_features").select("feature,enabled")
            .eq("group_id", group).in("feature", ["VOICE_CALLS", "VIDEO_CALLS"]));
        return Object.fromEntries(flags.map(f => [f.feature, f.enabled]));
    },
    reserve: row => result(sessions().insert(row).select().single()),
    async transition(call, status, fields) {
        const row = await result(sessions().update({ ...fields, status })
            .eq("id", call.id).eq("status", call.status).select().maybeSingle());
        if (!row) throw new CallError(409, "Call state changed");
        return row;
    },
    find(group, id) {
        const query = sessions().select().eq("group_id", group);
        return result((id ? query.eq("id", id) : query.eq("status", "active")).maybeSingle());
    },
    byRoom: room => result(sessions().select().eq("room_name", room).maybeSingle()),
    pending: () => pages(last => {
        const q = sessions().select().neq("status", "ended").order("id").limit(100);
        return last ? q.gt("id", last.id) : q;
    }),
    participants: id => pages(last => {
        const q = participants().select().eq("call_id", id).order("user_id").limit(100);
        return last ? q.gt("user_id", last.user_id) : q;
    }),
    admit: (call_id, user_id, membership_id) => result(participants().upsert({
        call_id, user_id, membership_id, revoked: false, authorized_at: new Date().toISOString()
    }, { onConflict: "call_id,user_id" })),
    revoke(id, user, authorizedAt) {
        const query = participants().update({ revoked: true, connected: false, changed_at: new Date().toISOString() })
            .eq("call_id", id).eq("user_id", user);
        return result(authorizedAt ? query.eq("authorized_at", authorizedAt) : query);
    },
    connected: (row, connected) => result(participants().update({
        connected, changed_at: new Date().toISOString()
    }).eq("call_id", row.call_id).eq("user_id", row.user_id)
        .eq("authorized_at", row.authorized_at).eq("membership_id", row.membership_id).eq("revoked", false)),
    disconnectAll: id => result(participants().update({ connected: false, revoked: true }).eq("call_id", id))
};
