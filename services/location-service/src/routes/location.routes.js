import express from 'express'
import { startLocation } from '../controllers/location.controller.js'
import { authenticateUser } from '../middleware/auth.middleware.js'
import { validateStartLocation } from '../middleware/validation.middleware.js'
import { authorizeGroupMember } from '../middleware/authorization.middleware.js'

const router = express.Router()

router.post(
    '/start',
    authenticateUser,
    validateStartLocation,
    authorizeGroupMember,
    startLocation
)

export default router