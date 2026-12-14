
import supabase from "../config/supabase.js";

export async function createGroup(name, description, ownerId) {

    const { data, error } = await supabase.rpc(
        "create_group",
        {
            p_name: name,
            p_description: description,
            p_owner_id: ownerId
        }
    );

    if (error) {
        throw error;
    }

    return data;
}
