
import supabase from "../config/supabase.js";

// 1. Find a group owned by the requesting user
export async function findOwnedGroup(groupId, userId) {

    const { data, error } = await supabase
        .from("groups")
        .select("id, name, owner_id")
        .eq("id", groupId)
        .eq("owner_id", userId)
        .maybeSingle();

    if (error) {
        throw error;
    }

    return data;
}

// 2. Create a new invitation
export async function createInvitation(invitationData) {

    const { data, error } = await supabase
        .from("group_invitations")
        .insert(invitationData)
        .select(`
            id,
            group_id,
            invited_by,
            invite_type,
            recipient,
            status,
            expires_at,
            created_at
        `)
        .single();

    if (error) {
        throw error;
    }

    return data;
}

export async function getMyInvitations(
    verifiedEmail,
    verifiedPhone
) {

    const currentTime = new Date().toISOString();

    const queries = [];

    // 1. Retrieve email invitations
    if (verifiedEmail) {

        queries.push(
            supabase
                .from("group_invitations")
                .select(`
                    id,
                    group_id,
                    invited_by,
                    invite_type,
                    recipient,
                    status,
                    expires_at,
                    created_at,
                    groups (
                        id,
                        name,
                        description
                    )
                `)
                .eq("invite_type", "EMAIL")
                .eq("recipient", verifiedEmail)
                .eq("status", "PENDING")
                .gt("expires_at", currentTime)
        );
    }

    // 2. Retrieve phone invitations
    if (verifiedPhone) {

        queries.push(
            supabase
                .from("group_invitations")
                .select(`
                    id,
                    group_id,
                    invited_by,
                    invite_type,
                    recipient,
                    status,
                    expires_at,
                    created_at,
                    groups (
                        id,
                        name,
                        description
                    )
                `)
                .eq("invite_type", "PHONE")
                .eq("recipient", verifiedPhone)
                .eq("status", "PENDING")
                .gt("expires_at", currentTime)
        );
    }

    // 3. No verified contact information
    if (queries.length === 0) {
        return [];
    }

    // 4. Execute database queries in parallel
    const results = await Promise.all(queries);

    const invitations = [];

    // 5. Collect query results
    for (const result of results) {

        if (result.error) {
            throw result.error;
        }

        invitations.push(...(result.data || []));
    }

    // 6. Sort newest invitations first
    invitations.sort(
        (a, b) =>
            new Date(b.created_at) -
            new Date(a.created_at)
    );

    return invitations;
}

export async function acceptInvitation(
    invitationId,
    userId,
    verifiedEmail,
    verifiedPhone
) {

    // 1. Execute PostgreSQL function
    const { data, error } = await supabase.rpc(
        "accept_invitation",
        {
            p_invitation_id: invitationId,
            p_user_id: userId,
            p_verified_email: verifiedEmail ?? null,
            p_verified_phone: verifiedPhone ?? null
        }
    );

    // 2. Handle database errors
    if (error) {
        throw error;
    }

    // 3. Return successful result
    return data;
}
export async function declineInvitation(
    invitationId,
    userId,
    verifiedEmail,
    verifiedPhone
) {

    // 1. Execute PostgreSQL function
    const { data, error } = await supabase.rpc(
        "decline_invitation",
        {
            p_invitation_id: invitationId,
            p_user_id: userId,
            p_verified_email: verifiedEmail ?? null,
            p_verified_phone: verifiedPhone ?? null
        }
    );

    // 2. Handle database errors
    if (error) {
        throw error;
    }

    // 3. Return successful result
    return data;
}
// Revoke a pending group invitation
export async function revokeInvitation(
    invitationId,
    userId
) {

    // 1. Execute PostgreSQL function
    const { data, error } = await supabase.rpc(
        "revoke_invitation",
        {
            p_invitation_id: invitationId,
            p_user_id: userId
        }
    );

    // 2. Handle database errors
    if (error) {
        throw error;
    }

    // 3. Return successful result
    return data;
}
// Retrieve invitations belonging to a group
export async function getGroupInvitations(groupId, userId) {

    // 1. Retrieve the group and its invitations
    const { data, error } = await supabase
        .from("groups")
        .select(`
            id,
            group_invitations (
                id,
                group_id,
                invited_by,
                invite_type,
                recipient,
                status,
                expires_at,
                created_at,
                responded_at
            )
        `)
        .eq("id", groupId)
        .eq("owner_id", userId)
        .order("created_at", {
            referencedTable: "group_invitations",
            ascending: false
        })
        .maybeSingle();

    // 2. Handle database errors
    if (error) {
        throw error;
    }

    // 3. Group missing or user is not the owner
    if (!data) {
        return null;
    }

    // 4. Return invitations
    return data.group_invitations ?? [];
}
// Join a group using an invitation link
export async function joinGroupByLink(tokenHash, userId) {

    // 1. Call Supabase SQL function
    const { data, error } = await supabase.rpc(
        "join_group_by_link",
        {
            p_token_hash: tokenHash,
            p_user_id: userId
        }
    );

    // 2. Handle database errors
    if (error) {
        throw error;
    }

    // 3. Return membership details
    return data;
}   
