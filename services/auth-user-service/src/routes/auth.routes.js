import { Router } from "express";
import {register,login} from "../controllers/auth.controller.js";
import authenticateUser from "../middleware/auth.middleware.js";
const router=Router();
router.get("/test",(req,res)=>{
    res.status(200).json({
        "message":"Auth service is working"
    });
});
router.post("/register", register);
router.post("/login", login);
router.get("/me",authenticateUser,(req,res)=>{
    res.status(200).json({
        success:true,
        user:req.user
    });
});
export default router;