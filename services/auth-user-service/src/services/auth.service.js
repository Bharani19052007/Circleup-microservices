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

export {registerUser,loginUser};