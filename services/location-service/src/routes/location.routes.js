import express from 'express'

import {
    startLocation,
    updateLocation,
    stopLocation,
    getLiveLocations
} from '../controllers/location.controller.js'

import { authenticateUser }
    from '../middleware/auth.middleware.js'

import { authorizeGroupMember }
    from '../middleware/authorization.middleware.js'

import {
    validateStartLocation,
    validateUpdateLocation,
    validateStopLocation,
    validateGetLocations
} from '../middleware/validation.middleware.js'

const router = express.Router()

router.post(
    '/start',
    authenticateUser,
    validateStartLocation,
    authorizeGroupMember,
    startLocation
)

router.patch(
    '/update',
    authenticateUser,
    validateUpdateLocation,
    authorizeGroupMember,
    updateLocation
)

router.post(
    '/stop',
    authenticateUser,
    validateStopLocation,
    authorizeGroupMember,
    stopLocation
)

router.get(
    '/live/:groupId',
    authenticateUser,
    validateGetLocations,
    authorizeGroupMember,
    getLiveLocations
)

export default router