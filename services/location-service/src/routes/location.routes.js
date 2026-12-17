import express from 'express'
import { startLocation } from '../controllers/location.controller.js'
import { authenticateUser } from '../middleware/auth.middleware.js'
import { validateStartLocation } from '../middleware/validation.middleware.js'

const router = express.Router()

router.post(
    '/start',
    authenticateUser,
    validateStartLocation,
    startLocation
)

export default router