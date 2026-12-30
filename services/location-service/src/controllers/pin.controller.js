import {
    createLocationPin,
    getGroupPins,
    deleteLocationPin
} from '../services/pin.service.js'

export const createPin = async (req, res, next) => {
    try {
        const userId = req.user.id
        const { groupId, latitude, longitude, label } = req.body

        const data = await createLocationPin(
            userId,
            groupId,
            latitude,
            longitude,
            label,
            { membershipId: req.membershipId }
        )

        res.status(201).json({
            message: 'Location pin created successfully',
            data
        })

    } catch (error) {
        next(error)
    }
}

export const getPins = async (req, res, next) => {
    try {
        const { groupId } = req.params

        const data = await getGroupPins(groupId)

        res.status(200).json({
            message: 'Location pins retrieved successfully',
            data
        })

    } catch (error) {
        next(error)
    }
}

export const deletePin = async (req, res, next) => {
    try {
        const pinId = req.params.id
        const userId = req.user.id
        const groupId = req.params.groupId

        const data = await deleteLocationPin(
            pinId,
            userId,
            groupId
        )

        if (!data) {
            return res.status(404).json({
                message: 'Location pin not found'
            })
        }

        res.status(200).json({
            message: 'Location pin deleted successfully',
            data
        })

    } catch (error) {
        next(error)
    }
}