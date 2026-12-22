import express from 'express'

import {
    createPin,
    getPins,
    deletePin
} from '../controllers/pin.controller.js'

import { authenticateUser }
    from '../middleware/auth.middleware.js'

import { authorizeGroupMember }
    from '../middleware/authorization.middleware.js'

import {
    validateCreatePin,
    validateDeletePin
} from '../middleware/pin.validation.middleware.js'

import { validateGetLocations }
    from '../middleware/validation.middleware.js'

import { authorizePinOwner }
    from '../middleware/pin.authorization.middleware.js'

const router = express.Router()

router.post(
    '/pin',
    authenticateUser,
    validateCreatePin,
    authorizeGroupMember,
    createPin
)

router.get(
    '/pins/:groupId',
    authenticateUser,
    validateGetLocations,
    authorizeGroupMember,
    getPins
)

router.delete(
    '/pin/:id',
    authenticateUser,
    validateDeletePin,
    authorizePinOwner,
    authorizeGroupMember,
    deletePin
)

export default router