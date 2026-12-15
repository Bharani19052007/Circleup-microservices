import supabase from "../config/supabase.js";

const registerUser = async (email,password)=>{
    const {data,error} = await supabase.auth.signUp({
        email:email,
        password:password
    });
    if(error){
        throw error;
    }
    return data;
}
const loginUser = async (email,password)=>{
    const {data,error} = await supabase.auth.signInWithPassword({
        email:email,
        password:password
    });
    if(error){
        throw error;
    }
    return data;
}
const getUserProfile=async (userId)=>{
    const {data,error} =await supabase.from('profiles').select('id,email,role,created_at').eq('id',userId).single();
    if(error){
        throw error;
    }
    return data;
}
const updateProfile = async (userId,profileData)=>{
    const {data,error} = await supabase.from("profiles").update(profileData).eq("id",userId).select().single();
    if(error){
        throw error;
    }
    return data;
}
export {registerUser,loginUser,getUserProfile,updateProfile};