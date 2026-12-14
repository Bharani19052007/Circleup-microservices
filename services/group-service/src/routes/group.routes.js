
import express from "express";

const router = express.Router();

router.post("/", (req, res) => {

    res.status(200).json({
        success: true,
        message: "Group route is working",
        data: req.body
    });

});

export default router;