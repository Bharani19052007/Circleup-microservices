import supabase, { supabaseAuth } from "../config/supabase.js";
import { createClient } from "@supabase/supabase-js";
const registerUser = async (email,password)=>{
    const {data,error} = await supabaseAuth.auth.signUp({
        email:email,
        password:password
    });
    if(error){
        throw error;
    }
    return data;
}
const loginUser = async (email,password)=>{
    const {data,error} = await supabaseAuth.auth.signInWithPassword({
        email:email,
        password:password
    });
    if(error){
        throw error;
    }
    return data;
}
const getUserProfile=async (userId)=>{
    const {data,error} =await supabase.from('profiles').select('id,email,role,full_name,username,bio,avatar_url,created_at').eq('id',userId).single();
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
const logoutUser = async(token)=>{
    const {data,error} = await supabase.auth.admin.signOut(token,"local");
    if(error){
        throw error;
    }
    return data;
}
const refreshUserSession = async (refreshToken)=>{
    const supaclient = createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{
        auth:{
            persistSession:false,
            autoRefreshToken:false
        }
    });
    const {data,error} = await supaclient.auth.refreshSession({
        refresh_token:refreshToken
    })
    if(error){
        throw error;
    }
    return data;
}
const verifyCurrentPassword = async (email,currentPassword)=>{
    const supaclient = createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{
        auth:{
            persistSession:false,
            autoRefreshToken:false
        }
    });
    const {data,error} = await supaclient.auth.signInWithPassword({
        email:email,
        password:currentPassword
    });
    if(error){
        throw error;
    }
    return data;
}
const changePassword= async(email,currentPassword,newPassword)=>{
    const supaclient = createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{
        auth:{
            persistSession:false,
            autoRefreshToken:false
        }
    });
    const {data,error} = await supaclient.auth.signInWithPassword({
        email:email,
        password:currentPassword
    });
    if(error){
        throw error;
    }
    const {data:updateData,error:updateError} = await supaclient.auth.updateUser({
        password:newPassword
    });
    if(updateError){
        throw updateError;
    }
    return updateData;
}
const sendPasswordResetEmail = async (email)=>{
    const supaclient = createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{
        auth:{
            persistSession:false,
            autoRefreshToken:false
        }
    });
    const {data,error} = await supaclient.auth.resetPasswordForEmail(email, {
        redirectTo: "http://localhost:5173/reset-password"
    });
    if(error){
        throw error;
    }
    return data;
}
const resetUserPassword = async (access_token, refresh_token, new_password) => {
    const supaclient = createClient(
        process.env.SUPABASE_URL,
        process.env.SUPABASE_PUBLISHABLE_KEY,
        {
            auth: {
                persistSession: false,
                autoRefreshToken: false
            }
        }
    );
    const { error: sessionError } = await supaclient.auth.setSession({
        access_token,
        refresh_token
    });
    if (sessionError) {
        throw sessionError;
    }
    const { data, error } = await supaclient.auth.updateUser({
        password: new_password
    });
    if (error) {
        throw error;
    }
    return data;
};
const getUsersByIds = async (userIds) => {
    const { data, error } = await supabase
        .from("profiles")
        .select("id,email,role,full_name,username,bio,avatar_url,created_at")
        .in("id", userIds);

    if (error) {
        throw error;
    }

    return data;
};
export {
    registerUser,
    loginUser,
    getUserProfile,
    updateProfile,
    logoutUser,
    refreshUserSession,
    verifyCurrentPassword,
    changePassword,
    sendPasswordResetEmail,
    resetUserPassword,
    getUsersByIds
};