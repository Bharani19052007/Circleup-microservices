import { getOwnedPin } from '../services/pin.service.js'

export const authorizePinOwner = async (req, res, next) => {
    try {
        const pinId = req.params.id
        const userId = req.user.id

        const pin = await getOwnedPin(pinId, userId)

        if (!pin) {
            return res.status(404).json({
                message: 'Pin not found or access denied'
            })
        }

        req.params.groupId = pin.group_id

        next()

    } catch (error) {
        next(error)
    }
}