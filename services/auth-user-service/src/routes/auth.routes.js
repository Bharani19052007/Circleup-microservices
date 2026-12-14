import { Router } from "express";
import {register,login} from "../controllers/auth.controller.js";
const router=Router();
router.get("/test",(req,res)=>{
    res.status(200).json({
        "message":"Auth service is working"
    });
});
router.post("/register", register);
router.post("/login", login);
export default router;