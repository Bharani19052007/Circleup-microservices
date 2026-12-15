import {registerUser,loginUser,getUserProfile,updateProfile} from "../services/auth.service.js";
const register = async (req,res)=>{
    try{
        const { email, password } = req.body;
        const data = await registerUser(email, password);
        res.status(201).json({
            "message":"User registered successfully",
            data:data
        });
    }
    catch(error){
        res.status(500).json({
            "message":"Internal server error",
            error:error.message
        });
    }
};
const login = async(req,res)=>{
    try{
        const {email,password} = req.body;
        const data= await loginUser(email,password);
        res.status(200).json({
            "message":"Logged in successfully",
            data:data
        });
    }
    catch(error){
        res.status(500).json({
            "message":"Internal server error",
            error:error.message
        });
    }
}
const getUserProfileController=async(req,res)=>{
    try{
        const userId =req.user.id;
        const data=await getUserProfile(userId);
        res.status(200).json({
            "message":"User profile fetched successfully",
            data:data
        });
    }
    catch(error){
        res.status(500).json({
            "message":"Internal server error",
            error:error.message
        });
    }
}
const updateProfileController = async (req,res) =>{
    try{
        const userId=req.user.id;
        const profileData=req.body;
        const data=await updateProfile(userId,profileData);
        res.status(200).json({
            "message":"User profile updated successfully",
            data:data
        });
    }
    catch(error){
        res.status(500).json({
            "message":"Internal server error",
            error:error.message
        });
    }
}
export {register,login,getUserProfileController,updateProfileController};