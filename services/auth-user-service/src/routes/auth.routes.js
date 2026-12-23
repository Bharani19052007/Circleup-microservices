import { Router } from "express";
import {register,login,getUserProfileController,updateProfileController, logout, refreshTokenController,changePasswordController,forgotPasswordController,resetPasswordController} from "../controllers/auth.controller.js";
import authenticateUser from "../middleware/auth.middleware.js";
const router=Router();
router.get("/test",(req,res)=>{
    res.status(200).json({
        "message":"Auth service is working"
    });
});
router.post("/register", register);
router.post("/login", login);
router.get("/me",authenticateUser,getUserProfileController);
router.patch("/me",authenticateUser,updateProfileController);
router.post("/logout",authenticateUser,logout);
router.post("/refresh",refreshTokenController);
router.post("/change-password",authenticateUser,changePasswordController);
router.post("/forgot-password",forgotPasswordController);
router.post("/reset-password",resetPasswordController);
export default router;
