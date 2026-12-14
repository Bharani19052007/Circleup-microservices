import {registerUser,loginUser} from "../services/auth.service.js";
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

export {register,login};